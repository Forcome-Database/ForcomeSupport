import { expect, test, type Page } from '@playwright/test';

/*
 * 汇率（第一期待办 20；R-FL-06、E-20、AC-P1-08，S13、S14）：P13 金额写冻结的美元值，非美元另起一行写原币与汇率日期；
 * 编辑登记抽屉里非美元金额框下即时显示折算，比例表与费用合计按折算后的美元算。
 * 汇率由 worker 的每日同步写入（启动时也同步一次）；开发测试环境与本机 e2e 的汇率来源是 Fake，从 2025-01-01 起
 * 每个工作日都是演示汇率 1 USD = 18.00 MXN、1.36 CAD。
 * 台账上已没有「新建登记」（D-36，合并期待办 01）：即时折算的用例改为先经造数接口（非生产环境的 POST /api/aftersales/registrations）
 * 登记一张美元的单、在它的编辑登记抽屉里改成非美元；原来「费用发生日及之前没有汇率」的用例（靠新建抽屉的费用发生日默认今天）随之删去，
 * 没有汇率的报错由集成测试 exchange-rates.int.test.ts 覆盖。登记的那张单用带时间戳的客户名找回来（售后单不能删）。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const drawer = (page: Page) => page.getByRole('dialog');
const textbox = (page: Page, name: string) =>
  drawer(page).getByRole('textbox', { name, exact: true });

async function choose(page: Page, label: string, option: string): Promise<void> {
  await drawer(page)
    .getByRole('combobox', { name: new RegExp(`^${label}`) })
    .click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** 北京时间的今天（抽屉里费用发生日的默认值） */
function beijingToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

/**
 * 等 worker 启动时的汇率同步写完（刚部署或刚起 e2e 服务时可能还在跑）。在页面里 fetch：与页面同一个会话、
 * 同一套证书校验（开发测试环境的根证书只装进了冒烟容器的 Chromium，Node 端的 page.request 不信任它）
 */
async function waitForRates(page: Page, date: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async (day) => {
          const res = await fetch(`/api/aftersales/exchange-rates?date=${day}`);
          const body = (await res.json()) as { rates?: { MXN: unknown } };
          return body.rates?.MXN ?? null;
        }, date),
      { timeout: 30_000 },
    )
    .not.toBeNull();
}

/**
 * 经造数接口登记一张 Forcome Direct 的「退款或部分补偿」（客户使用问题：三组都是 FSH 100，没有生产厂；费用都是美元，
 * 费用发生日今天、负责人王磊），返回售后单号。在页面里 fetch（与页面同一个会话、同一套证书校验）
 */
async function registerRefund(page: Page, customer: string): Promise<string> {
  return page.evaluate(
    async ({ customer, today }) => {
      const json = async (res: Response) => {
        if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
        return res.json() as Promise<Record<string, unknown>>;
      };
      const stores = (await json(await fetch('/api/channel/store-options'))) as unknown as {
        stores: { id: string; name: string }[];
      };
      const options = (await json(
        await fetch('/api/aftersales/registration-options'),
      )) as unknown as { owners: { id: string; name: string }[] };
      const usd = (amount: string) => ({ amount, currency: 'USD' });
      const fsh = { fsh: 100, factory: 0 };
      const created = await json(
        await fetch('/api/aftersales/registrations', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            method: 'refund_or_compensation',
            storeId: stores.stores.find((s) => s.name === 'Forcome Direct')?.id,
            site: 'US',
            orderNumber: '302-8811234-9901122',
            customerName: customer,
            sourceTicket: '',
            feeDate: today,
            ownerId: options.owners.find((o) => o.name === '王磊')?.id,
            responsibility: 'customer_use',
            responsibilityReason: '',
            factory: null,
            ratios: { product: fsh, freight: fsh, other: fsh },
            claimTarget: null,
            claimStatus: null,
            partSku: null,
            partQuantity: null,
            shipper: null,
            carrier: '',
            shipDate: null,
            trackingNumber: '',
            fees: {
              productCost: usd('0.00'),
              freight: usd('0.00'),
              compensation: usd('1.00'),
              otherCost: usd('0.00'),
            },
          }),
        }),
      );
      return created.number as string;
    },
    { customer, today: beijingToday() },
  );
}

test('非美元金额：编辑登记抽屉里即时折算成美元，保存后台账写美元与「原币 · 汇率 日期」（S13、S14、R-FL-06）', async ({
  page,
}) => {
  const customer = `E2E 汇率 ${Date.now()}`;
  await loginAs(page, '王磊');
  await waitForRates(page, beijingToday());
  // 示例台账在 2026 年 9 月，台账默认只列本月：带上费用发生日
  await page.goto('/aftersales/ledger?from=2026-09-01&to=2026-09-30');

  // 示例单 S-20260911-0020：额外赔偿冻结为 $49.39，下方写原币与汇率日期，悬停说明汇率的来源
  const sample = page.getByTestId('ledger-row').filter({ hasText: 'S-20260911-0020' });
  await expect(sample).toContainText('$49.39');
  await expect(sample).toContainText('MX$889.00 · 汇率 09-10');
  await expect(
    sample.getByTitle('汇率取费用发生日的欧洲央行日汇率；售后负责人可修改并记审计'),
  ).toBeVisible();

  // 登记一张美元的单（费用发生日今天），回到默认的本月，打开它的编辑登记抽屉改成非美元
  const number = await registerRefund(page, customer);
  await page.goto('/aftersales/ledger');
  await page
    .getByTestId('ledger-row')
    .filter({ hasText: number })
    .getByRole('button', { name: `打开 ${number} 的登记` })
    .click();
  await expect(drawer(page).getByRole('heading', { name: `编辑登记 · ${number}` })).toBeVisible();
  await textbox(page, '额外赔偿').fill('889.00');
  await choose(page, '额外赔偿的币种', 'MXN');
  await textbox(page, '产品成本').fill('12');
  await choose(page, '产品成本的币种', 'CAD');

  // 金额框下：≈ 美元 · 汇率 月-日（1 USD = 汇率 币种）；美元金额下面没有折算
  const date = String.raw`汇率 \d{2}-\d{2}`;
  await expect(
    drawer(page).getByText(new RegExp(String.raw`^≈ \$49\.39 · ${date}（1 USD = 18\.00 MXN）$`)),
  ).toBeVisible();
  await expect(
    drawer(page).getByText(new RegExp(String.raw`^≈ \$8\.82 · ${date}（1 USD = 1\.36 CAD）$`)),
  ).toBeVisible();
  await expect(drawer(page).getByText(/^≈ /)).toHaveCount(2);
  // 比例表与合计按折算后的美元算：其他费用 $49.39、产品成本 $8.82，全部 FSH 承担
  await expect(drawer(page).getByText('费用合计 $58.21')).toBeVisible();
  await expect(drawer(page).getByText('FSH 合计 $58.21 · 工厂合计 $0.00')).toBeVisible();

  await drawer(page).getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByText('登记已保存')).toBeVisible();
  await expect(drawer(page)).toBeHidden();

  const row = page.getByTestId('ledger-row').filter({ hasText: customer });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('$49.39');
  await expect(row).toContainText(new RegExp(`MX\\$889\\.00 · ${date}`));
  await expect(row).toContainText('$8.82');
  await expect(row).toContainText(new RegExp(`CA\\$12\\.00 · ${date}`));
  // 美元的运费只写美元，没有原币一行
  await expect(row.getByText(/^汇率 /)).toHaveCount(2);
  await expect(
    row.getByTitle('汇率取费用发生日的欧洲央行日汇率；售后负责人可修改并记审计'),
  ).toHaveCount(2);

  // 售后负责人改汇率（这里经接口改；界面入口在编辑登记抽屉，见 ledger-states.spec.ts）：美元值按新汇率重算，悬停说明写手工修改的汇率（S14 补充小样之二）
  const changed = await page.evaluate(async (name) => {
    const ledger = (await (await fetch('/api/aftersales/ledger')).json()) as {
      items: { number: string; version: number; customerName: string | null }[];
    };
    const item = ledger.items.find((i) => i.customerName === name);
    if (!item) return 0;
    const res = await fetch(`/api/aftersales/${item.number}/rates`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: item.version, rates: { compensation: '17.5' } }),
    });
    return res.status;
  }, customer);
  expect(changed).toBe(200);
  await page.reload();
  await expect(row).toContainText('$50.80');
  await expect(
    row.getByTitle('汇率为手工修改：1 USD = 17.50 MXN（售后负责人修改，已记入审计日志）'),
  ).toBeVisible();
  await expect(
    row.getByTitle('汇率取费用发生日的欧洲央行日汇率；售后负责人可修改并记审计'),
  ).toHaveCount(1);
});
