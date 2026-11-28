function percentText(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "";
  const rounded = Math.round(numeric * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/\.?0+$/, "");
}

function supportPercentFromDiscount(discountPercent) {
  const numeric = Number(discountPercent);
  return Number.isFinite(numeric) ? 100 - numeric : undefined;
}

function supportTextFromDiscountPercent(discountPercent) {
  const support = supportPercentFromDiscount(discountPercent);
  return Number.isFinite(support) ? percentText(support) : "";
}

module.exports = {
  percentText,
  supportPercentFromDiscount,
  supportTextFromDiscountPercent,
};
