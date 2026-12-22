// Runs before every test file. Bun loads .env in tests too, so set everything
// that matters here: tests must never reach a real PocketBase by accident.
process.env.POCKETBASE_URL = 'http://127.0.0.1:1'
process.env.PB_SUPERUSER_EMAIL = 'test@example.com'
process.env.PB_SUPERUSER_PASSWORD = 'not-used'
// With a trailing slash on purpose: the CSRF check must accept it
process.env.APP_URL = 'https://v2i.example.com/'
process.env.MAX_FRAMES = '2000'
process.env.LOGIN_RATE_LIMIT = '3'
process.env.UPLOAD_RATE_LIMIT = '5'
process.env.STORAGE_QUOTA_MB = ''
process.env.TRUST_PROXY = ''
process.env.WEBHOOK_ALLOW_PRIVATE = ''
process.env.PDF_FONT = ''
