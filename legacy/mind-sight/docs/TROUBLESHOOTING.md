# Troubleshooting

## Electron Won't Launch

**`credentials.cc: Permission denied`**

```bash
sudo sysctl -w kernel.unprivileged_userns_clone=1
```

**`Cannot find module`**
Run `npm install` from the root directory.

## Python Backend Issues

**Python service not starting**
Check that the virtual environment is activated and dependencies installed:

```bash
cd backend-python
source venv/bin/activate
pip install -r requirements.txt
python -m spacy download en_core_web_sm
```

**CUDA not detected**
Verify PyTorch CUDA support: `python -c "import torch; print(torch.cuda.is_available())"`

**spaCy model not found**
Download the model: `python -m spacy download en_core_web_sm`

## Build Issues

**Turborepo cache stale**

```bash
npm run clean
npm install
npm run build
```

## Import Issues

**JSON import fails**
Make sure the file is a valid Claude AI or ChatGPT export JSON. The parsers expect specific format structures from each platform.
