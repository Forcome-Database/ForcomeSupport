import { amazonOrdersClient } from './amazon-orders';
import { amazonSqsClient } from './amazon-sqs';
import type { AnyClientDefinition } from './definition';
import { dingtalkClient } from './dingtalk';
import { dingtalkRobotClient } from './dingtalk-robot';
import { exchangeRateClient } from './exchange-rate';
import { gmailClient, gmailPushClient } from './gmail';
import { imapClient } from './imap';
import { jijiaClient } from './jijia';
import { shopifyClient } from './shopify';
import { amazonFeedsClient } from './sp-api-feeds';
import { track17Client } from './track17';

/**
 * 登记的外部客户端（ADR 0009 修订）。各集成在自己的待办里用 defineClient 定义后加到这里：
 * Gmail（08、09）、163 企业邮箱 IMAP（35）、钉钉（05）、SP-API 订单与 SQS（12）、Shopify 订单（11）、汇率（20）、运维群的钉钉机器人（28）、
 * 积加、17TRACK 与 SP-API Feeds（23；Shopify 的写接口在 shopifyClient 里）。
 * 没登记的客户端取不到，CLIENT_MODE_<系统> 写了没登记的系统名会拒绝启动。
 */
export const clientDefinitions: readonly AnyClientDefinition[] = [
  gmailPushClient,
  gmailClient,
  imapClient,
  exchangeRateClient,
  dingtalkClient,
  shopifyClient,
  amazonOrdersClient,
  amazonSqsClient,
  dingtalkRobotClient,
  jijiaClient,
  track17Client,
  amazonFeedsClient,
];
