/* One browser/account, one module controlling Douyin at a time. No timers send messages here. */
(() => {
  'use strict';
  let owner = null, blockedReason = '', sequence = Promise.resolve();
  const key = 'rxAgent.coordinator';
  const clone = x => x == null ? null : JSON.parse(JSON.stringify(x));
  const save = async () => globalThis.RXAgent.native.storage.session.set({[key]: {owner, blockedReason}});
  const serial = fn => { const result = sequence.then(fn); sequence = result.catch(() => {}); return result; };
  globalThis.RXCoordinator = {
    snapshot: () => ({owner: clone(owner), blockedReason}),
    restore: async value => { owner = value?.owner || null; blockedReason = value?.blockedReason || ''; },
    acquire: (module, options = {}) => serial(async () => {
      if (!['collect','reception'].includes(module)) throw Error('未知执行模块');
      if (blockedReason || owner) {
        if(!blockedReason&&owner?.module==='collect'&&owner.kind==='peer'&&module==='reception'&&options.kind==='execute'&&options.manual===false)globalThis.RXAgent.hooks.scheduler?.deferReception?.(options.generation);
        return false;
      }
      owner = {module, kind: options.kind || 'operation', generation:RXAgent.stamp(module), since: Date.now(), ...(options.runId ? {runId:options.runId}: {})};
      await save(); return true;
    }),
    release: (module,expected={}) => serial(async () => {
      if (owner?.module !== module||expected.kind&&owner.kind!==expected.kind||expected.runId&&owner.runId!==expected.runId) return false;
      const previous=clone(owner);
      await globalThis.RXAgent.detachModule(module);
      owner = null; await save();
      globalThis.RXAgent.hooks.scheduler?.wake?.('page-idle',previous);
      return true;
    }),
    update: (module, values) => serial(async () => { if(owner?.module===module){owner={...owner,...values};await save();} }),
    reserve: reason => serial(async () => { if(owner||blockedReason)return false;blockedReason=reason;await save();return true; }),
    unreserve: reason => serial(async () => {if(blockedReason===reason){blockedReason='';await save();}}),
    resolvedRecovery: () => serial(async () => { if(blockedReason.startsWith('未结算私信任务')){blockedReason='';await save();} }),
    assert: module => { if (blockedReason || owner?.module !== module) throw Error(blockedReason || '另一模块正在操作页面，请等待空闲后重试');RXAgent.assertGeneration(owner.generation,module); },
    block: reason => serial(async () => { blockedReason = String(reason || '待人工核对'); await save(); }),
    reset: () => serial(async () => { await globalThis.RXAgent.detachModule('collect'); await globalThis.RXAgent.detachModule('reception'); owner = null; blockedReason = ''; await save(); })
  };
})();
