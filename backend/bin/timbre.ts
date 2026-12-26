#!/usr/bin/env node
import { parseArgs } from 'node:util';
import QRCode from 'qrcode';
import { loadConfig } from '../src/config.ts';
import { migrate } from '../src/db.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetDatabase, SEED } from '../src/seed.ts';

const USAGE = `Uso: timbre <comando>

  migrate                          Aplica las migraciones pendientes
  bootstrap [--address "<texto>"]  Crea el único hogar (idempotente)
  issue-admin-invite               Emite un código de administrador, válido por 24 h
  seed                             Solo DEV: crea la base, borra los datos y carga los de prueba`;

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { address: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    process.exitCode = command || values.help ? 0 : 1;
    return;
  }
  process.env.TIMBRE_LOG ??= 'off';
  const config = loadConfig();
  const rt = await createRuntime(config);
  try {
    switch (command) {
      case 'migrate': {
        const applied = await migrate(rt.db);
        console.log(applied.length ? `Migraciones aplicadas: ${applied.join(', ')}` : 'La base ya está al día');
        break;
      }
      case 'bootstrap': {
        const { created, url } = await rt.home.bootstrap(values.address ?? 'Dirección sin configurar');
        console.log(created ? 'Hogar creado' : 'El hogar ya existía: no se cambió nada');
        console.log(`URL del QR: ${url}`);
        break;
      }
      case 'issue-admin-invite': {
        const inv = await rt.home.createInvite(null, { role: 'admin' });
        console.log(await QRCode.toString(inv.url, { type: 'terminal', small: true }));
        console.log(`Código de administrador: ${inv.code}\nVence: ${inv.expires_at.toISOString()}`);
        break;
      }
      case 'seed':
        await resetDatabase(rt.db, config);
        console.log(`Base ${config.db.database} lista. Timbre: ${config.publicUrl}/t/${SEED.qrToken}`);
        break;
      default:
        console.error(`Comando desconocido: ${command}\n\n${USAGE}`);
        process.exitCode = 1;
    }
  } finally {
    await rt.db.close();
  }
}

main().catch((err: Error) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
