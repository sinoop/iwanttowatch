import { SvgXml } from 'react-native-svg'
import { renderSVG } from 'uqr'

/** A QR code for a link, black on white, like the web app's vote and invite codes. */
export function QrCode({ value, size = 144 }: { value: string; size?: number }) {
  return <SvgXml xml={renderSVG(value, { whiteColor: '#ffffff', blackColor: '#000000' })} width={size} height={size} />
}
