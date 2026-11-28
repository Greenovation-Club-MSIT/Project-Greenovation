# How to Run Backend (Flask Custom CMS)

## 1. Create Virtual Environment & Install Dependencies (First Time)
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate
pip install -r requirements.txt
```

## 2. Start the Flask Server
From the project root:
```bash
npm run dev:backend
```
Or directly from `backend/`:
```bash
python app.py
```

## 3. Open in Browser
Navigate to:
```
http://localhost:8080/admin/
```

- **Clearance Passcode:** `Greenovation@2026!`
- **Health Endpoint:** `http://localhost:8080/api/health`
