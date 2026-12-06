import { fakeModelDefaults } from './modules/ai';
import { modelClient, type IntegrationClients } from './modules/integration';

/**
 * 给本进程的 Fake 模型装上默认应答（合并期待办 12，协调者 2026-12-06 定；ADR 0014 修订）：模型网关接 Fake 时（非生产环境默认），
 * translate 的原文语言按正文检测（ai/fake-model.ts），不再一律是英语。上层模块的写法由组装根注入，integration 不引用 ai（ADR 0005）。
 * api、worker 与测试工具各装一次；生产环境不接 Fake，不装；登记清单里没有模型客户端（测试工具只登记示范客户端时）也不装
 */
export function installFakeModelDefaults(clients: IntegrationClients): void {
  if (!clients.registered(modelClient)) return;
  if (clients.globalMode(modelClient.system) !== 'fake') return;
  clients.fake(modelClient).answerByDefault(fakeModelDefaults);
}
