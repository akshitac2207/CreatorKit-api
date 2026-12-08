import express from 'express';
import routes from './routes/index.js';

const app = express();

// Room for a 50,000-character transcript in a repurpose job.
app.use(express.json({ limit: '256kb' }));
app.use(routes);

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status ?? 500).json({ error: err.message ?? 'Internal server error' });
});

export default app;
