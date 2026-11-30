const Mode = require('./mode')

/**
 * ECI (Extended Channel Interpretation) segment.
 *
 * `getLength()` returns the assignment value itself: this is what qr.js uses
 * to render the `ECI 000026 (UTF-8)` label in its summary. ECI segments carry
 * no character count indicator: the assignment value is written after the
 * 4-bit mode indicator as a length prefix followed by the value bits:
 *
 *   0   + 7 bits  (8 bits total)  for 0 <= v < 128
 *   10  + 14 bits (16 bits total) for 128 <= v < 16384
 *   110 + 21 bits (24 bits total) for 16384 <= v < 1000000
 */
function ECIData (value) {
  this.mode = Mode.ECI
  const v = Number(value)
  if (!Number.isInteger(v) || v < 0 || v >= 1000000) {
    throw new RangeError('Invalid ECI assignment value: ' + value)
  }
  this.value = v
}

ECIData.getBitsLength = function getBitsLength (value) {
  if (value < 128) return 8
  if (value < 16384) return 16
  if (value < 1000000) return 24
  throw new RangeError('Invalid ECI assignment value: ' + value)
}

ECIData.prototype.getLength = function getLength () {
  return this.value
}

ECIData.prototype.getBitsLength = function getBitsLength () {
  return ECIData.getBitsLength(this.value)
}

ECIData.prototype.write = function (bitBuffer) {
  const v = this.value
  if (v < 128) {
    bitBuffer.put(0, 1)
    bitBuffer.put(v, 7)
  } else if (v < 16384) {
    bitBuffer.put(2, 2)
    bitBuffer.put(v, 14)
  } else {
    bitBuffer.put(6, 3)
    bitBuffer.put(v, 21)
  }
}

module.exports = ECIData
