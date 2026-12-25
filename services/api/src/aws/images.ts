/** The image function, invoked from the API function (`lambda:InvokeFunction` on that one function). */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { ImageJob, ImageProcessor, ImageResult } from '../ports';
import { ImageError } from '../ports';

export class LambdaImageProcessor implements ImageProcessor {
  private readonly client: LambdaClient;

  constructor(
    private readonly functionName: string,
    client?: LambdaClient,
  ) {
    this.client = client ?? new LambdaClient({});
  }

  async process(job: ImageJob): Promise<ImageResult> {
    const out = await this.client.send(new InvokeCommand({ FunctionName: this.functionName, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify(job)) }));
    if (out.FunctionError || !out.Payload) throw new Error('ImageFunctionFailed');
    const result = JSON.parse(Buffer.from(out.Payload).toString('utf8')) as ImageResult | { error?: string };
    if ('error' in result && result.error) throw new ImageError(result.error === 'too_large' ? 'too_large' : 'not_an_image');
    return result as ImageResult;
  }
}
