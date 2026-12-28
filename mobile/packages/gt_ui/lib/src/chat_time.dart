import 'package:intl/intl.dart';

/// "4:50 PM" for today, "Dec 26, 4:50 PM" before that, with the year if it
/// is not this one.
String formatChatTime(DateTime? dt, {DateTime? now}) {
  if (dt == null) return '';
  final today = now ?? DateTime.now();
  if (dt.year != today.year) return DateFormat('MMM d, y, h:mm a').format(dt);
  final sameDay = dt.month == today.month && dt.day == today.day;
  return DateFormat(sameDay ? 'h:mm a' : 'MMM d, h:mm a').format(dt);
}
