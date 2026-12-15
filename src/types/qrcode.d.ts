declare module 'qrcode' {
  const QRCode: {
    toString(text: string, options: {type:'svg', margin:number, width:number,errorCorrectionLevel:'M',color:{dark:string,light:string}}):Promise<string>
    toDataURL(
      text: string,
      options?: {
        errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'
        margin?: number
        width?: number
        color?: { dark?: string; light?: string }
      },
    ): Promise<string>
  }
  export default QRCode
}
