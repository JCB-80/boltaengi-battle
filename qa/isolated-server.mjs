import { startBattleServer } from '../server.mjs';

if (!process.env.BOLTAENGI_QA_DATA) throw new Error('Missing isolated QA data directory');
const server = await startBattleServer(0, '127.0.0.1', { dataDir: process.env.BOLTAENGI_QA_DATA });
console.log(`QA_PORT=${server.address().port}`);
