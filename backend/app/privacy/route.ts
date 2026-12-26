import { page } from '../../src/http/api.ts';
import { messagePage, privacyPage } from '../../src/http/pages.ts';

export const dynamic = 'force-dynamic';
export const GET = page(async ({ rt }) => privacyPage(rt.config.privacyContact), (e) => messagePage(e.status, e.message));
