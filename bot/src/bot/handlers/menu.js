/**
 * Butoanele meniului principal (callback_data m:<acțiune>) — navigare între
 * aceleași ecrane ca și comenzile, cu „← Meniu" înapoi. Fiecare acțiune
 * lucrează doar pe contul celui care apasă (ctx.from), ca și comenzile.
 */

import { t } from '../../i18n/index.js';
import { guard } from '../../lib/safe.js';
import { MENU_CALLBACK_RE } from '../keyboards.js';
import { applyReplies, isRepliesOn } from './replies.js';
import { createAgent, sendConnectPrompt } from './agent.js';
import {
  homeView,
  helpView,
  languageView,
  agentsView,
  repliesView,
  sendView,
} from '../views.js';

export function register(bot, deps) {
  const { db, config, logger } = deps;

  bot.callbackQuery(MENU_CALLBACK_RE, guard(async (ctx) => {
    const action = ctx.match[1];
    const user = ctx.from ? await db.findUserByTelegramId(ctx.from.id) : null;
    const lang = user?.language ?? config.defaultLanguage;

    // Fără cont (buton vechi / user nou): trimite la /start, fără alte efecte.
    if (!user) {
      await ctx.answerCallbackQuery({ text: t(lang, 'start_first').replace(/^👋 /, '') });
      return;
    }

    switch (action) {
      case 'r:on':
      case 'r:off': {
        const enabled = action === 'r:on';
        await applyReplies(deps, user.id, enabled);
        await ctx.answerCallbackQuery({ text: t(lang, enabled ? 'toast_replies_on' : 'toast_replies_off') });
        await sendView(ctx, repliesView(lang, enabled, { changed: true }), { edit: true });
        return;
      }
      case 'new': {
        await ctx.answerCallbackQuery();
        const base = t(lang, 'default_agent_name');
        let name = base;
        for (let i = 2; await db.findAgentByName(user.id, name); i += 1) name = `${base} ${i}`;
        await createAgent(ctx, deps, { user, lang, name });
        return;
      }
      case 'have':
        await ctx.answerCallbackQuery();
        await sendConnectPrompt(ctx, deps, { lang });
        return;
      case 'agents':
        await ctx.answerCallbackQuery();
        await sendView(ctx, agentsView(lang, await db.listAgents(user.id)), { edit: true });
        return;
      case 'replies':
        await ctx.answerCallbackQuery();
        await sendView(ctx, repliesView(lang, await isRepliesOn(db, user)), { edit: true });
        return;
      case 'lang':
        await ctx.answerCallbackQuery();
        await sendView(ctx, languageView(lang), { edit: true });
        return;
      case 'help':
        await ctx.answerCallbackQuery();
        await sendView(ctx, helpView(lang), { edit: true });
        return;
      default: {
        const dc = /^dc:(\d+):(telegram|matrix)$/.exec(action);
        if (dc) {
          const channel = dc[2];
          const res = await db.removeAgentChannel({ userId: user.id, ref: dc[1], channel });
          const key = res === 'ok' ? 'channel_removed' : res === 'last_channel' ? 'channel_last' : 'channel_not_connected';
          await ctx.answerCallbackQuery({ text: t(lang, key, { channel: t(lang, `channel_name_${channel}`) }).replace(/<[^>]+>/g, '') });
          await sendView(ctx, agentsView(lang, await db.listAgents(user.id)), { edit: true });
          return;
        }
        // home
        await ctx.answerCallbackQuery();
        await sendView(ctx, homeView(lang), { edit: true });
      }
    }
  }, logger));
}
