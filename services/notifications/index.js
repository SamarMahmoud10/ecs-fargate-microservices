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

// Internal only: Nginx does not expose /internal
app.post('/internal/notify', async (req, res) => {
  const { user, message } = req.body;
  await redis.rPush(`notifications:${user}`, message);
  console.log(`notify ${user}: ${message}`);
  res.sendStatus(202);
});

app.get('/api/notifications', async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'login first' });
  res.json(await redis.lRange(`notifications:${user}`, 0, -1));
});

redis.connect().then(() => app.listen(PORT, () => console.log('notifications on', PORT)));
