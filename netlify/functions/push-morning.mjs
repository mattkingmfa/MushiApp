import { morning } from '../lib/push.mjs';
export default async () => { console.log('held overnight, sent:', await morning()); };
// 8 AM in Los Angeles is 16:00 UTC in winter and 15:00 in summer. It runs at both; only the right one sends.
export const config = { schedule: '0 15,16 * * *' };
