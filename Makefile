.PHONY: up down logs migrate seed test

# Build và chạy toàn bộ hệ thống. Giao diện: http://localhost:8080
up:
	docker compose up --build -d

down:
	docker compose down

logs:
	docker compose logs -f --tail=100

# Migration thường chạy tự động khi public-api khởi động; lệnh này để chạy thủ công.
migrate:
	docker compose exec public-api node_modules/.bin/tsx scripts/migrate.ts

# Nạp tài khoản demo, ngân hàng câu hỏi, đề thi và một kỳ thi đã phát hành.
seed:
	docker compose exec public-api node_modules/.bin/tsx scripts/seed-demo.ts

test:
	npm test
