const express = require('express');
const { createClient } = require('redis');
const { randomUUID } = require('crypto');

const { PORT = 3000, REDIS_URL, NOTIFICATIONS_URL, DEMO_USER, DEMO_PASSWORD } = process.env;
const redis = createClient({ url: REDIS_URL });
const app = express();
app.use(express.json());

app.get('/health', (req, res) => res.send('ok'));

// Returns the logged-in user for this request, or null
async function currentUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  return token ? redis.get(`session:${token}`) : null;
}

// Login: returns a token kept in Redis for 1 hour
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (username !== DEMO_USER || password !== DEMO_PASSWORD) {
    return res.status(401).json({ error: 'wrong username or password' });
  }
  const token = randomUUID();
  await redis.set(`session:${token}`, username, { EX: 3600 });
  res.json({ token });
});

redis.connect().then(() => app.listen(PORT, () => console.log('auth on', PORT)));
