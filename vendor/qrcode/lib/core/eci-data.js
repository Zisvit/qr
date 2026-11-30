const Mode = require('./mode')

/**
 * ECI (Extended Channel Interpretation) segment.
 *
 * `getLength()` returns the assignment value itself: this is what qr.js uses
 * to render the `ECI 000026 (UTF-8)` label in its summary. ECI segments carry
 * no character count indicator; the value is written directly after the
 * 4-bit mode indicator using 8, 16 or 24 bits depending on its range.
 */
function ECIData (value) {
  this.mode = Mode.ECI
  this.value = Number(value)
}

ECIData.getBitsLength = function getBitsLength (value) {
  if (value <= 0x7f) return 8
  if (value <= 0x3fff) return 16
  return 24
}

ECIData.prototype.getLength = function getLength () {
  return this.value
}

ECIData.prototype.getBitsLength = function getBitsLength () {
  return ECIData.getBitsLength(this.value)
}

ECIData.prototype.write = function (bitBuffer) {
  bitBuffer.put(this.value, this.getBitsLength())
}

module.exports = ECIData
