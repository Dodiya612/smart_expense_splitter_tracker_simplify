# Coinscious

Coinscious is a smart expense splitter and tracker. It keeps your personal spending and your shared expenses in one place and shows who owes whom.

Made by Group 28 for IT314 Software Engineering.

**Website:** https://coinscious-three.vercel.app

The server runs on a free plan. If nobody has used it for a while, the first request can take over a minute.

## Features

- **Expenses:** add, edit, delete with undo, search and filter
- **Recurring expenses:** daily, weekly, monthly or yearly, with pause and cancel
- **Groups:** create a group and invite people with a link or code
- **Splitting:** equal, exact amounts, percentages or parts
- **Balances:** see who owes whom and settle up
- **Budgets:** set limits and get alerts
- **Insights:** charts of your spending by category and over time
- **Bill scanning:** take a photo of a bill, check the details and save
- **AI:** category suggestions and an assistant that answers questions about your spending
- **Notifications** for groups, budgets and recurring expenses

## Built with

| Part | Technology |
|---|---|
| App and website | React Native, Expo, TypeScript |
| Server | Python 3.12, FastAPI, SQLAlchemy |
| Database | PostgreSQL 16 |
| AI and bill reading | scikit-learn, Groq, OCR.space, Tesseract |
| Hosting | Vercel (website), Render (server), Supabase (database) |

## Folders

| Folder | What is in it |
|---|---|
| `mobile/` | The app and website |
| `backend/` | The server, database migrations and server tests |
| `ml/` | The category model and its training data |
| `evals/` | Test sets and reports for the AI features |
| `packages/api-client/` | TypeScript types made from the server's API |
| `docs/` | Requirements, user stories and other documents |

## Run it on your computer

You need Git, Python 3.12, Node.js 22 and Docker (or your own PostgreSQL 16). The commands are for PowerShell.

### 1. Get the code

```powershell
git clone https://github.com/Dodiya612/smart_expense_splitter_tracker_simplify.git
cd smart_expense_splitter_tracker_simplify
```

### 2. Start the server

```powershell
cd backend
docker compose up -d
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
$env:PYTHONPATH = ".."
python -m alembic upgrade head
python -m uvicorn app.main:app --reload --port 8000
```

Open http://localhost:8000/api/v1/docs to see the API.

The settings are in `backend/.env`. To use the AI features, add your own `GROQ_API_KEY` and `OCR_SPACE_API_KEY` there. Values in square brackets are placeholders: replace them, or leave them empty if you do not need that feature. Never commit this file.

### 3. Start the app

Open a second window in the project folder.

```powershell
cd mobile
npm install
npm run web
```

The website opens at http://localhost:8081. For a phone, use `npm start` and scan the code with Expo Go.

## Run the tests

Server (in `backend`, with the virtual environment on):

```powershell
pip install pytest pytest-asyncio hypothesis
python -m pytest
```

App (in `mobile`):

```powershell
npm test
```

## Documents

- [User stories](docs/G28_user_stories.md)
- [Requirements](docs/Requirements_FR_NFR_DR.md)
- [How shares and balances are calculated](ledger.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Backups](docs/BACKUP_AND_RESTORE.md)
- [Security review](docs/security/SECURITY_REVIEW.md)
- [How to contribute](Contributing.md)

## Team

| Name | GitHub |
|---|---|
| Jay Sandipbhai Vaghela | [@202401237](https://github.com/202401237) |
| Vishva Pradipbhai Vatalia | [@Vishva1240](https://github.com/Vishva1240) |
| Ved Manilal Bhoraniya | [@VEd-b4](https://github.com/VEd-b4) |
| Yagnik Hareshkumar Arvadiya | [@202401252yagnik](https://github.com/202401252yagnik) |
| Vivek Ravibhai Dodiya | [@Dodiya612](https://github.com/Dodiya612) |
| Parthiv Panchal | [@202401259](https://github.com/202401259) |
| Aryan Dineshbhai Panara | [@Aryan99099](https://github.com/Aryan99099) |
| Harshul Girishbhai Parikh | [@Parikh-Harshul](https://github.com/Parikh-Harshul) |
| Vishwa Dilipbhai Patel | [@VishwaPatel07](https://github.com/VishwaPatel07) |
| Riya Praxep Soni | [@RiyaSoni-20](https://github.com/RiyaSoni-20) |
