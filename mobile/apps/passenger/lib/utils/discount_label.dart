import 'package:gt_mock/gt_mock.dart';
import 'package:gt_ui/gt_ui.dart';

/// One line naming the discounts on an offer, e.g.
/// "15% Return Ride + Promo code Discount applied (-CA$25)".
String discountLabel(
  OfferPriceBreakdown b,
  String currency, {
  bool applied = false,
}) {
  final hasReturn = b.returnDiscountAmount > 0;
  final hasEnquiry = b.enquiryDiscountAmount > 0;
  final promo = b.promotion > 0;
  final String name;
  if (hasReturn && hasEnquiry) {
    name = '15% Return + 5% Enquiry${promo ? ' + Promo code' : ''} Discount';
  } else if (hasEnquiry) {
    name = '5% Enquiry${promo ? ' + Promo code' : ''} Discount';
  } else if (hasReturn) {
    name = '15% Return Ride${promo ? ' + Promo code' : ''} Discount';
  } else {
    name = promo ? 'Promo code Discount' : '15% Return Ride Discount';
  }
  return '$name${applied ? ' applied' : ''} '
      '(-${formatMoney(b.fullDiscount, currency)})';
}
