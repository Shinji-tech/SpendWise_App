# Receipt OCR service (PP-OCRv6_small_det text detection + VietOCR Vietnamese recognition) as a web API.
# Built for a Hugging Face "Docker" Space (CPU, port 7860) but runs anywhere Docker runs:
#   docker build -t spendwise-ocr .
#   docker run -p 8000:7860 -e OCR_API_KEY=choose-a-long-random-secret spendwise-ocr
FROM python:3.11-slim

# Libraries OpenCV and Paddle need at run time.
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# Hugging Face runs containers as user 1000, so create it and keep everything it must write inside its home.
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user PATH=/home/user/.local/bin:$PATH \
    PADDLE_PDX_CACHE_HOME=/home/user/.paddlex \
    TORCH_HOME=/home/user/.cache/torch \
    OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    PADDLE_PDX_MODEL_SOURCE=huggingface PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True \
    FLAGS_use_mkldnn=0 OCR_DET_MODEL=PP-OCRv6_small_det OCR_VIETOCR_MODEL=vgg_transformer
WORKDIR /home/user/app

# 1) Libraries. CPU-only PyTorch keeps the image a few hundred MB smaller than the default build.
COPY --chown=user requirements.txt .
RUN pip install --no-cache-dir --upgrade pip \
 && pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir --no-deps vietocr==0.3.13 \
 && pip install --no-cache-dir einops gdown requests tqdm pyyaml

# 2) The code.
COPY --chown=user . .

# 3) Download the model weights now, so the first receipt isn't slow. If a download is blocked at build time the
#    service simply downloads them when it starts, so this step never fails the build.
RUN python -c "from config.settings import OCRConfig; from main import make_engine; make_engine('paddle_vietocr', 'real', OCRConfig())._build(); print('models ready')" \
    || echo "Model pre-download skipped; they will download when the service starts (see /api/health)."

ENV OCR_ENGINE=paddle_vietocr OCR_PRELOAD=1 MAX_UPLOAD_MB=10
# Fail the build early if the app cannot even be imported (cheap check, loads no models).
RUN python -c "import api.app, main; print('app imports ok')"
EXPOSE 7860
# One worker: the models are big and the engine handles one receipt at a time anyway.
# Cloud Run tells us the port in $PORT; Hugging Face uses 7860.
CMD ["sh", "-c", "exec uvicorn api.app:app --host 0.0.0.0 --port ${PORT:-7860} --workers 1"]
