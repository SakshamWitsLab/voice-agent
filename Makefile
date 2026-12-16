.PHONY: setup dev server web build test docker clean

setup:
	python3 -m venv server/.venv
	server/.venv/bin/pip install -q -r server/requirements.txt
	cd web && npm install --no-fund --no-audit
	@[ -f .env ] || (cp .env.example .env && echo "created .env from .env.example — add your keys there")
	@echo "ready — run: make dev"

dev:
	./scripts/dev.sh

server:
	cd server && .venv/bin/uvicorn app.main:app --port 8787 --reload

web:
	cd web && npm run dev

# Builds the studio so the FastAPI process can serve it at http://127.0.0.1:8787
build:
	cd web && npm run build

test:
	cd server && .venv/bin/python -m pytest -q

docker:
	docker compose up --build

clean:
	rm -rf web/dist web/node_modules server/.venv server/.pytest_cache server/app/__pycache__ server/app/*/__pycache__
