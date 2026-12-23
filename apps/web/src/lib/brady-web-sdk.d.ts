/** The documented parts of the Brady Web SDK that Forge uses (the package ships no types). https://sdk.bradyid.com/web_sdk_api/ */
declare module '@bradycorporation/brady-web-sdk' {
  export default class BradySdk {
    constructor(callback: (mostRecentUpdates: string[] | null) => void, collectAnalytics?: boolean)

    /** Opens the browser's Bluetooth chooser. The printer's ownership id is left in localStorage ("ownershipID"). */
    showDiscoveredBleDevices(): Promise<boolean | string | null>
    isConnected(): boolean
    getConnectionErrorMessage(): string
    isSupportedBrowser(): Promise<boolean>

    /** One print job with a page for each image. */
    printBitmaps(bitmaps: HTMLImageElement[]): Promise<boolean>
    setCopies(copies: number): void
    setCutOption?(cutOption: number): void

    printerName?: string | null
    printerModel?: string | null
    status?: string | null
    message?: string | null
    messageTitle?: string | null
    messageRemedy?: string | null
    errorSeverity?: string | null
    supplyRemainingPercentage?: number | null
    ribbonRemainingPercent?: number | null
    supplyIsDirectThermal?: boolean | null
  }
}
