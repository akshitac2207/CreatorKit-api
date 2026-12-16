import express from 'express';
import routes from './routes/index.js';
import { env } from './config/env.js';

const app = express();

// CORS: echo back only origins listed in CORS_ORIGIN. Requests without an Origin header
// (curl, the mobile app) are not browser cross-origin calls and pass through unchanged.
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin) {
    res.vary('Origin');
    if (env.corsOrigins.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
  }

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Room for a 50,000-character transcript in a repurpose job.
app.use(express.json({ limit: '256kb' }));
app.use(routes);

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (!err.status || err.status >= 500) console.error(err);
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'The file is too large' });
  }
  res.status(err.status ?? 500).json({ error: err.message ?? 'Internal server error' });
});

export default app;
