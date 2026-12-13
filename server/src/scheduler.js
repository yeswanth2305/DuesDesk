import { assessDueFees } from './late-fees.js';
import { dispatchNext } from './notifications.js';

export function startBillingScheduler(provider) {
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      await assessDueFees();
    } catch (error) {
      console.error('Late-fee scheduler tick failed', { name: error.name, code: error.code });
    }
    try {
      if (provider) {
        for (let index = 0; index < 100; index++) {
          if (!await dispatchNext(provider)) break;
        }
      }
    } catch (error) {
      console.error('Notification scheduler tick failed', { name: error.name, code: error.code });
    } finally {
      busy = false;
    }
  }
  setInterval(tick, 15000).unref();
  void tick();
}
