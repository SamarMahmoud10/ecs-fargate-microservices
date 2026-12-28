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

app.get('/api/orders', async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'login first' });
  const orders = await redis.lRange(`orders:${user}`, 0, -1);
  res.json(orders.map((o) => JSON.parse(o)));
});

app.post('/api/orders', async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'login first' });
  const { item } = req.body || {};
  if (!item) return res.status(400).json({ error: 'item is required' });
  const order = { id: randomUUID(), item };
  await redis.rPush(`orders:${user}`, JSON.stringify(order));

  // Service-to-service call by DNS name (Cloud Map on AWS)
  try {
    await fetch(`${NOTIFICATIONS_URL}/internal/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, message: `Order created: ${item}` }),
      signal: AbortSignal.timeout(2000),
    });
  } catch (err) {
    console.error('notification failed:', err.message); // the order is still saved
  }
  res.status(201).json(order);
});

redis.connect().then(() => app.listen(PORT, () => console.log('orders on', PORT)));
