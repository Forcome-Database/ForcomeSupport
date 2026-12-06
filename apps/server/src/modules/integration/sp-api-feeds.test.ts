import { describe, expect, it } from 'vitest';
import { adjustmentItemIds, cancelFeed, parseProcessingReport, refundFeed } from './sp-api-feeds';

/*
 * Feeds 文档的生成与处理报告的解析（待办 23）：fast-xml-parser 生成与解析，转义与实体由它处理。
 * 处理报告的样子照 SP-API 文档「Feed processing report」的示例（含缩进、DocumentTransactionID、实体）。
 */

describe('Feeds 文档', () => {
  it('订单调整：每个商品行一条，多行时 MerchantAdjustmentItemID 加 -行号；特殊字符转义，按解析结果找回 FS-ref', () => {
    const doc = refundFeed({
      sellerId: 'A1&B<2>',
      orderId: '302-8811234-9901122',
      reference: 'FS-ABCDEFGHIJKLMNOPQRST',
      reason: 'CustomerReturn',
      currency: 'MXN',
      items: [
        { orderItemId: '11111', amount: '500.00' },
        { orderItemId: '22222', amount: '389.00' },
      ],
    });
    expect(doc.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(doc).toContain('<MerchantIdentifier>A1&amp;B&lt;2&gt;</MerchantIdentifier>');
    expect(doc).toContain('<MessageType>OrderAdjustment</MessageType>');
    expect(doc).toContain('<Amount currency="MXN">389.00</Amount>');
    expect(adjustmentItemIds(doc)).toEqual([
      'FS-ABCDEFGHIJKLMNOPQRST-1',
      'FS-ABCDEFGHIJKLMNOPQRST-2',
    ]);
  });

  it('只有一行时 MerchantAdjustmentItemID 就是 FS-ref；不是订单调整的文档找不到', () => {
    const doc = refundFeed({
      sellerId: 'S',
      orderId: '302-8811234-9901122',
      reference: 'FS-ONE',
      reason: 'CustomerReturn',
      currency: 'USD',
      items: [{ orderItemId: '1', amount: '64.00' }],
    });
    expect(adjustmentItemIds(doc)).toEqual(['FS-ONE']);
    const cancel = cancelFeed({
      sellerId: 'S',
      orderId: '302-8811234-9901122',
      cancelReason: 'NoInventory',
    });
    expect(cancel).toContain(
      '<OrderAcknowledgement><AmazonOrderID>302-8811234-9901122</AmazonOrderID><StatusCode>Failure</StatusCode><CancelReason>NoInventory</CancelReason></OrderAcknowledgement>',
    );
    expect(adjustmentItemIds(cancel)).toEqual([]);
    expect(adjustmentItemIds('<html>不是 feed</html>')).toEqual([]);
  });
});

describe('处理报告', () => {
  it('读处理条数与出错说明（实体还原）', () => {
    const report = `<?xml version="1.0" encoding="UTF-8"?>
<AmazonEnvelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="amzn-envelope.xsd">
  <Header>
    <DocumentVersion>1.02</DocumentVersion>
    <MerchantIdentifier>M_EXAMPLE</MerchantIdentifier>
  </Header>
  <MessageType>ProcessingReport</MessageType>
  <Message>
    <MessageID>1</MessageID>
    <ProcessingReport>
      <DocumentTransactionID>4200000000</DocumentTransactionID>
      <StatusCode>Complete</StatusCode>
      <ProcessingSummary>
        <MessagesProcessed>2</MessagesProcessed>
        <MessagesSuccessful>1</MessagesSuccessful>
        <MessagesWithError>1</MessagesWithError>
        <MessagesWithWarning>0</MessagesWithWarning>
      </ProcessingSummary>
      <Result>
        <MessageID>1</MessageID>
        <ResultCode>Error</ResultCode>
        <ResultMessageCode>18028</ResultMessageCode>
        <ResultDescription>Amount &amp; currency do not match the order</ResultDescription>
      </Result>
      <Result>
        <MessageID>1</MessageID>
        <ResultCode>Warning</ResultCode>
        <ResultMessageCode>99</ResultMessageCode>
        <ResultDescription>只是提醒</ResultDescription>
      </Result>
    </ProcessingReport>
  </Message>
</AmazonEnvelope>`;
    expect(parseProcessingReport(report)).toEqual({
      processed: 2,
      successful: 1,
      withError: 1,
      errors: ['Amount & currency do not match the order'],
    });
  });

  it('认不出的内容按「什么都没处理」算', () => {
    expect(parseProcessingReport('<html>出错页</html>')).toEqual({
      processed: 0,
      successful: 0,
      withError: 0,
      errors: [],
    });
  });
});
