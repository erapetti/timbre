import { page } from '../../src/http/api.ts';
import { appPage, messagePage } from '../../src/http/pages.ts';
import { latestRelease } from '../../src/http/files.ts';

export const dynamic = 'force-dynamic';
export const GET = page(async ({ rt }) => appPage(await latestRelease(rt.config.appDir)), (e) => messagePage(e.status, e.message));
