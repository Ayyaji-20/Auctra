declare module 'pino-roll' {
  interface PinoRollOptions {
    file: string | (() => string)
    frequency?: number | string
    extension?: string
    mkdir?: boolean
    limit?: { count?: number }
    dateFormat?: string
  }

  export default function build(
    options: PinoRollOptions
  ): Promise<NodeJS.WritableStream>
}
