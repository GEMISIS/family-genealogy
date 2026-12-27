/** The image function, invoked from the API function (`lambda:InvokeFunction` on that one function). */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { ImageJob, ImageProcessor, ImageResult, PreviewJob, PreviewResult, StripJob, StripResult } from '../ports';
import { ImageError } from '../ports';

export class LambdaImageProcessor implements ImageProcessor {
  private readonly client: LambdaClient;

  constructor(
    private readonly functionName: string,
    client?: LambdaClient,
  ) {
    this.client = client ?? new LambdaClient({});
  }

  private async invoke<T>(job: ImageJob | StripJob | PreviewJob): Promise<T> {
    const out = await this.client.send(new InvokeCommand({ FunctionName: this.functionName, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify(job)) }));
    if (out.FunctionError || !out.Payload) throw new Error('ImageFunctionFailed');
    const result = JSON.parse(Buffer.from(out.Payload).toString('utf8')) as T | { error?: string };
    if (result && typeof result === 'object' && 'error' in result && result.error) throw new ImageError(result.error === 'too_large' ? 'too_large' : 'not_an_image');
    return result as T;
  }

  process(job: ImageJob): Promise<ImageResult> {
    return this.invoke<ImageResult>(job);
  }

  strip(job: StripJob): Promise<StripResult> {
    return this.invoke<StripResult>(job);
  }

  async preview(job: PreviewJob): Promise<Uint8Array> {
    return Buffer.from((await this.invoke<PreviewResult>(job)).data, 'base64');
  }
}
