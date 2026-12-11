from pathlib import Path
import importlib.util
import json
import sys
import tempfile
import threading
import unittest
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer

MODULE = Path(__file__).resolve().parents[2] / 'server/local_model/serve.py'
spec = importlib.util.spec_from_file_location('textcad_local_serve', MODULE)
serve = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = serve
spec.loader.exec_module(serve)


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.config = serve.Config(self.root/'base', self.root/'runs', self.root/'train.jsonl', self.root/'cache', 'Qwen/test', 'revision-1')
        self.config.training_directory.mkdir()

    def run_fixture(self, name='run_20261204_120000', status='completed', mode='full_training', model='Qwen/test'):
        run = self.config.training_directory/name
        (run/'adapter').mkdir(parents=True)
        (run/'run.json').write_text(json.dumps({'mode':mode,'status':status,'config':{'model_id':model,'model_revision':'revision-1'}}))
        (run/'adapter/adapter_config.json').write_text(json.dumps({'base_model_name_or_path':model,'revision':'revision-1'}))
        (run/'adapter/adapter_model.safetensors').write_bytes(b'fixture-only-not-real-weights')
        return run

    def test_waiting_health_does_not_import_torch_or_allocate_model(self):
        runtime = serve.ModelRuntime(self.config)
        self.assertEqual(runtime.health()['state'], 'waiting_for_training')
        self.assertFalse(runtime.health()['available'])
        self.assertIsNone(runtime.model)
        self.assertNotIn('torch',sys.modules)

    def test_incomplete_adapter_is_rejected_even_when_weights_exist(self):
        self.run_fixture(status='loading')
        with self.assertRaisesRegex(serve.ModelError,'training_incomplete'):
            serve.completed_run(self.config)

    def test_completed_run_is_available_but_not_loaded_by_health(self):
        run = self.run_fixture()
        runtime = serve.ModelRuntime(self.config)
        self.assertEqual(serve.completed_run(self.config),run)
        self.assertEqual(runtime.health()['state'],'ready')
        self.assertTrue(runtime.health()['available'])
        self.assertIsNone(runtime.model)
        self.assertNotIn('torch',sys.modules)

    def test_smoke_checkpoint_is_never_accepted(self):
        self.run_fixture(mode='smoke_check_not_a_trained_release')
        with self.assertRaisesRegex(serve.ModelError,'training_incomplete'):
            serve.completed_run(self.config)

    def test_newer_training_prevents_silent_fallback_to_old_adapter(self):
        self.run_fixture()
        self.run_fixture(name='run_20261204_130000',status='loading')
        with self.assertRaisesRegex(serve.ModelError,'training_incomplete'):
            serve.completed_run(self.config)

    def test_wrong_base_or_missing_weights_is_rejected(self):
        run = self.run_fixture(model='different')
        with self.assertRaisesRegex(serve.ModelError,'wrong_model'):
            serve.completed_run(self.config)
        (run/'run.json').write_text(json.dumps({'mode':'full_training','status':'completed','config':{'model_id':'Qwen/test','model_revision':'revision-1'}}))
        (run/'adapter/adapter_model.safetensors').unlink()
        with self.assertRaisesRegex(serve.ModelError,'training_incomplete'):
            serve.completed_run(self.config)

    def test_generation_before_completion_rejects_without_loading(self):
        runtime = serve.ModelRuntime(self.config)
        with self.assertRaisesRegex(serve.ModelError,'training_incomplete'):
            runtime.generate('сделай куб 20 мм')
        self.assertIsNone(runtime.model)
        self.assertNotIn('torch',sys.modules)

    def test_busy_request_is_rejected_instead_of_queueing_gpu_jobs(self):
        runtime = serve.ModelRuntime(self.config)
        runtime.lock.acquire()
        self.addCleanup(runtime.lock.release)
        with self.assertRaisesRegex(serve.ModelError,'busy'):
            runtime.generate('сделай куб 20 мм')

    def test_config_uses_paths_relative_to_config_file_and_loopback_only(self):
        data={'base_model':'base','training_directory':'runs','training_dataset':'train.jsonl','model_id':'Qwen/test','model_revision':'revision-1'}
        file=self.root/'local-model.json'
        file.write_text(json.dumps(data))
        self.assertEqual(serve.Config.read(file).base_model,self.root/'base')
        data['host']='0.0.0.0'
        file.write_text(json.dumps(data))
        with self.assertRaises(ValueError):
            serve.Config.read(file)


class HttpTests(unittest.TestCase):
    def setUp(self):
        class FakeRuntime:
            def health(self):return {'state':'waiting_for_training','available':False}
            def generate(self,message):
                if message=='wait':raise serve.ModelError('training_incomplete')
                return {'source':'[textcad version=1]\n[root body]','finish_reason':'stop'}
        self.server=ThreadingHTTPServer(('127.0.0.1',0),serve.make_handler(FakeRuntime()))
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)
        self.url=f'http://127.0.0.1:{self.server.server_port}'

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def test_health_and_generation_contract(self):
        with urllib.request.urlopen(self.url+'/health') as response:
            self.assertFalse(json.load(response)['available'])
            self.assertEqual(response.headers['Cache-Control'],'no-store')
        request=urllib.request.Request(self.url+'/generate',data=json.dumps({'message':'куб'}).encode(),headers={'Content-Type':'application/json'})
        with urllib.request.urlopen(request) as response:
            self.assertEqual(json.load(response)['finish_reason'],'stop')

    def test_waiting_returns_service_unavailable_and_cross_origin_is_rejected(self):
        for headers,message,status in [({'Content-Type':'application/json'},'wait',503),({'Content-Type':'application/json','Origin':'https://example.com'},'куб',403)]:
            request=urllib.request.Request(self.url+'/generate',data=json.dumps({'message':message}).encode(),headers=headers)
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request)
            self.assertEqual(caught.exception.code,status)
            caught.exception.close()


if __name__=='__main__':unittest.main()
