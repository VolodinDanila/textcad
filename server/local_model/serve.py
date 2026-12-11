"""Loopback TextCAD inference service. Health checks never load Torch or GPU weights."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import threading
import traceback


class ModelError(Exception):
    def __init__(self, code: str, status: int = 503):
        super().__init__(code)
        self.code, self.status = code, status


@dataclass(frozen=True)
class Config:
    base_model: Path
    training_directory: Path
    training_dataset: Path
    cache_directory: Path
    model_id: str
    model_revision: str
    host: str = '127.0.0.1'
    port: int = 8765
    max_input_tokens: int = 1024
    max_new_tokens: int = 1536

    @classmethod
    def read(cls, filename: Path) -> Config:
        data = json.loads(filename.read_text(encoding='utf-8-sig'))
        def location(key: str, default: str | None = None) -> Path:
            value = Path(data.get(key, default) or '')
            return (value if value.is_absolute() else filename.resolve().parent / value).resolve()
        for key in ('base_model', 'training_directory', 'training_dataset', 'model_id', 'model_revision'):
            if not isinstance(data.get(key), str) or not data[key].strip():
                raise ValueError(f'Missing local-model.json field: {key}')
        host, port = data.get('host', '127.0.0.1'), int(data.get('port', 8765))
        if host not in ('127.0.0.1', 'localhost') or not 1 <= port <= 65535:
            raise ValueError('The local model service must use a loopback host and a valid port.')
        input_limit, output_limit = int(data.get('max_input_tokens', 1024)), int(data.get('max_new_tokens', 1536))
        if not 1 <= input_limit <= 8192 or not 1 <= output_limit <= 4096:
            raise ValueError('Invalid token limits in local-model.json.')
        return cls(location('base_model'), location('training_directory'), location('training_dataset'),
                   location('cache_directory', '.local-model-cache'), data['model_id'], data['model_revision'],
                   host, port, input_limit, output_limit)


def completed_run(config: Config) -> Path:
    if not config.training_directory.is_dir():
        raise ModelError('training_incomplete')
    runs = sorted((p for p in config.training_directory.glob('run_*') if p.is_dir()), reverse=True)
    if not runs:
        raise ModelError('training_incomplete')
    # Never silently fall back to an older checkpoint while the newest run is training.
    run = runs[0]
    try:
        metadata = json.loads((run / 'run.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raise ModelError('training_incomplete') from None
    if metadata.get('status') == 'failed':
        raise ModelError('training_failed')
    if metadata.get('mode') != 'full_training' or metadata.get('status') != 'completed':
        raise ModelError('training_incomplete')
    trained_config = metadata.get('config', {})
    if trained_config.get('model_id') != config.model_id or trained_config.get('model_revision') != config.model_revision:
        raise ModelError('wrong_model')
    adapter = run / 'adapter'
    try:
        adapter_config = json.loads((adapter / 'adapter_config.json').read_text(encoding='utf-8'))
        weights = adapter / 'adapter_model.safetensors'
        if not weights.is_file() or weights.stat().st_size == 0:
            raise ModelError('training_incomplete')
        if adapter_config.get('base_model_name_or_path') != config.model_id:
            raise ModelError('wrong_model')
        if adapter_config.get('revision') != config.model_revision:
            raise ModelError('wrong_model')
    except (OSError, ValueError):
        raise ModelError('training_incomplete') from None
    return run


class ModelRuntime:
    def __init__(self, config: Config):
        self.config = config
        self.lock = threading.Lock()
        self.model = self.tokenizer = self.torch = None
        self.loaded_run: Path | None = None
        self.loading = False
        self.last_error = False

    def health(self) -> dict:
        base = {'model': self.config.model_id}
        try:
            run = completed_run(self.config)
        except ModelError as error:
            state = 'training_failed' if error.code == 'training_failed' else 'waiting_for_training' if error.code == 'training_incomplete' else 'error'
            return {**base, 'state': state, 'available': False}
        if self.loading:
            return {**base, 'state': 'loading', 'available': False}
        if self.last_error:
            return {**base, 'state': 'error', 'available': False}
        return {**base, 'state': 'loaded' if self.loaded_run == run else 'ready', 'available': True}

    def _load(self, run: Path):
        if self.loaded_run == run and self.model is not None:
            return
        self.loading = True
        try:
            if not (self.config.base_model / 'model.safetensors').is_file():
                raise ModelError('model_not_configured')
            os.environ['HF_HOME'] = str(self.config.cache_directory)
            os.environ['HF_HUB_OFFLINE'] = '1'
            os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
            os.environ['TOKENIZERS_PARALLELISM'] = 'false'
            import torch
            from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
            from peft import PeftModel
            if not torch.cuda.is_available():
                raise ModelError('model_load_failed')
            torch.set_num_threads(4)
            self.model = None
            if self.torch is not None:
                import gc
                gc.collect()
                torch.cuda.empty_cache()
            quantization = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.float16)
            model = AutoModelForCausalLM.from_pretrained(self.config.base_model, local_files_only=True,
                quantization_config=quantization, device_map={'': 0}, dtype=torch.float16,
                attn_implementation='sdpa', use_kernels=False)
            model = PeftModel.from_pretrained(model, run / 'adapter', is_trainable=False)
            model.eval()
            self.tokenizer = AutoTokenizer.from_pretrained(self.config.base_model, local_files_only=True)
            self.model, self.torch, self.loaded_run, self.last_error = model, torch, run, False
            print(f'Loaded trained adapter: {run.name}', flush=True)
        except Exception as error:
            self.last_error = True
            traceback.print_exc()
            if isinstance(error, ModelError):
                raise
            raise ModelError('model_load_failed') from error
        finally:
            self.loading = False

    def generate(self, message: str) -> dict:
        if not isinstance(message, str) or not message.strip() or len(message) > 8000:
            raise ModelError('invalid_request', 400)
        if not self.lock.acquire(blocking=False):
            raise ModelError('busy')
        try:
            run = completed_run(self.config)
            # Use exactly the trusted system instruction used by this training corpus.
            try:
                with self.config.training_dataset.open(encoding='utf-8') as handle:
                    system = json.loads(next(handle))['messages'][0]
                if system.get('role') != 'system' or not isinstance(system.get('content'), str):
                    raise ValueError('Missing training system prompt')
            except (OSError, ValueError, KeyError, IndexError, StopIteration, TypeError) as error:
                raise ModelError('model_not_configured') from error
            self._load(run)
            tokenizer, torch = self.tokenizer, self.torch
            inputs = tokenizer.apply_chat_template([system, {'role': 'user', 'content': message.strip()}],
                tokenize=True, add_generation_prompt=True, return_tensors='pt', return_dict=False)
            if inputs.shape[1] > self.config.max_input_tokens:
                raise ModelError('input_too_long', 400)
            inputs = inputs.to('cuda')
            with torch.inference_mode():
                output = self.model.generate(input_ids=inputs, attention_mask=torch.ones_like(inputs),
                    max_new_tokens=self.config.max_new_tokens, do_sample=False, use_cache=True,
                    pad_token_id=tokenizer.eos_token_id)
            generated = output[0, inputs.shape[1]:]
            source = tokenizer.decode(generated, skip_special_tokens=True)
            if not source.strip():
                raise ModelError('empty_generation', 502)
            eos = self.model.generation_config.eos_token_id
            eos_ids = eos if isinstance(eos, list) else [eos]
            truncated = len(generated) >= self.config.max_new_tokens and int(generated[-1]) not in eos_ids
            return {'source': source, 'model': self.config.model_id, 'run_id': run.name,
                    'finish_reason': 'length' if truncated else 'stop'}
        except ModelError:
            raise
        except Exception as error:
            traceback.print_exc()
            raise ModelError('generation_failed', 500) from error
        finally:
            self.lock.release()


def make_handler(runtime):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def reply(self, status: int, payload: dict):
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            if self.path.split('?')[0] != '/health':
                self.reply(404, {'error': 'not_found'})
                return
            self.reply(200, runtime.health())

        def do_POST(self):
            if self.path != '/generate':
                self.reply(404, {'error': 'not_found'})
                return
            # Browser clients use the app backend. No cross-origin GPU job endpoint.
            if self.headers.get('Origin') or self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                self.reply(403, {'error': 'invalid_request'})
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if length <= 0 or length > 40_000:
                    raise ModelError('invalid_request', 400)
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise ModelError('invalid_request', 400)
                self.reply(200, runtime.generate(body.get('message')))
            except ModelError as error:
                self.reply(error.status, {'error': error.code})
            except (ValueError, UnicodeError, TimeoutError):
                self.reply(400, {'error': 'invalid_request'})
    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=Path('local-model.json'))
    args = parser.parse_args()
    config = Config.read(args.config)
    runtime = ModelRuntime(config)
    server = ThreadingHTTPServer((config.host, config.port), make_handler(runtime))
    server.daemon_threads = True
    print(f'TextCAD local model service: http://{config.host}:{config.port}', flush=True)
    print(json.dumps(runtime.health()), flush=True)
    print('GPU weights load on the first generation request after training is completed.', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
