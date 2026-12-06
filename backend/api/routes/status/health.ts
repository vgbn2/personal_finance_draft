const healthRoute = {
  path: '/health',
  status: (): number => 200,
  handle: (): { ok: true; service: string } => ({ ok: true, service: 'sovereign-web' }),
};

export default healthRoute;
