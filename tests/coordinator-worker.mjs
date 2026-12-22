import { Coordinator } from '../lib/coordinator.mjs';

// All processes hold separate DB connections before the parent opens the gate.
process.once('message', ({ path, policy, now, request, action }) => {
  const db = new Coordinator({ path, policy, mode: 'synthetic', clock: () => now });
  process.once('message', () => {
    const result = action === 'reserve' ? db.reserve(request) : db.claim(request.requestId);
    if (action === 'crash') {
      // Die immediately following commit. No timeout/callback, close or cleanup.
      if (!result.ok) throw new Error(result.code);
      process.kill(process.pid, 'SIGKILL');
      return;
    }
    db.close();
    process.send(result);
    process.disconnect();
  });
  process.send('ready');
});
