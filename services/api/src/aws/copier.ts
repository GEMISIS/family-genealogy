/** Asks the copy function (copyHandler.ts) for a run and does not wait for it: Lambda queues the event and answers at once. */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

export function lambdaCopyStarter(functionName: string, client = new LambdaClient({ maxAttempts: 1 })): () => Promise<void> {
  // nothing about the source goes along: the function reads from the database what is wanted
  return async () => void (await client.send(new InvokeCommand({ FunctionName: functionName, InvocationType: 'Event', Payload: Buffer.from('{}') })));
}
