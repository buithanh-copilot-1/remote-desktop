/** CRC32 (IEEE) tính dần theo từng khối, để kiểm tra file nhận đủ và đúng mà không cần giữ cả file trong RAM. */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export class Crc32 {
  private crc = 0xffffffff;

  update(data: Uint8Array) {
    let c = this.crc;
    for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    this.crc = c;
    return this;
  }

  digest() {
    return (this.crc ^ 0xffffffff) >>> 0;
  }
}
