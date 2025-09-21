# Quick Start

```bash
# 1. Clone
git clone https://github.com/sanchez314c/mind-sight.git
cd mind-sight

# 2. Install Node dependencies
npm install

# 3. Set up Python backend
cd backend-python
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python -m spacy download en_core_web_sm
cd ..

# 4. Launch
./scripts/dev.sh

# 5. Import a conversation
# Click Import, select a Claude AI or ChatGPT JSON export
```

You should see the MindSight window with conversation list, analysis dashboard, and search.
