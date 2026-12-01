import { SNSClient } from '@aws-sdk/client-sns'
import { env } from '../config/env'

let _client: SNSClient | undefined

export function getSnsClient(): SNSClient {
  if (!_client) {
    _client = new SNSClient({
      region: env.AWS_SNS_REGION ?? env.AWS_REGION ?? 'ap-south-1',
      ...(env.AWS_SNS_ENDPOINT ? { endpoint: env.AWS_SNS_ENDPOINT } : {}),

      ...(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
        ? {
            credentials: {
              accessKeyId: env.AWS_ACCESS_KEY_ID,
              secretAccessKey: env.AWS_SECRET_ACCESS_KEY
            }
          }
        : {})
    })
  }
  return _client
}

export function closeSnsClient(): void {
  if (_client) {
    _client.destroy()
    _client = undefined
  }
}
