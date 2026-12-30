# ScholarShop - Chat Service

Socket.io service that handles real-time buyer-seller chat for ScholarShop. It runs separately from the main API and stores messages through it.

**Live site:** https://scholar-shop-front-haf7.vercel.app

## Run locally
```bash
npm install
cp config/config.env.example config/config.env   # set API_ENDPOINT and JWT_SECRET (same as backend)
npm run dev
```
