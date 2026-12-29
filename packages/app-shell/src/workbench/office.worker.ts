import { parseOffice } from './office'
self.onmessage = ({ data }: { data: { bytes: Uint8Array; extension: string } }) => {
  try {
    self.postMessage(parseOffice(data.bytes, data.extension))
  } catch {
    self.postMessage(null)
  }
}
