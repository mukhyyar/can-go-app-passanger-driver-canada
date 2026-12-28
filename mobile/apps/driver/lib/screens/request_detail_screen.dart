import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:gt_api/gt_api.dart';
import 'package:gt_mock/gt_mock.dart';
import 'package:gt_ui/gt_ui.dart';
import 'package:provider/provider.dart';

import '../offer/inline_offer_form.dart';
import '../offer/offer_helpers.dart';
import '../state/app_state.dart';
import '../utils/error_utils.dart';
import 'offer_review_screen.dart';
import 'stripe_instructions_sheet.dart';

class RequestDetailScreen extends StatefulWidget {
  const RequestDetailScreen({super.key, required this.requestId});

  final String requestId;

  @override
  State<RequestDetailScreen> createState() => _RequestDetailScreenState();
}

class _RequestDetailScreenState extends State<RequestDetailScreen> {
  DriverRequest? _request;
  List<DriverVehicle> _vehicles = [];
  bool _loading = true;
  String? _error;
  bool _submitting = false;
  bool _withdrawing = false;
  String? _offerError;
  bool _mapFullscreen = false;
  int _selectedRouteIndex = 0;
  List<GtRouteOption> _availableRoutes = const [];
  late OfferDraft _draft;
  final _outCtrl = TextEditingController();
  final _retCtrl = TextEditingController();
  Timer? _refreshTimer;

  @override
  void initState() {
    super.initState();
    _draft = OfferDraft();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _load();
      try {
        context.read<AppState>().subscribeRide(widget.requestId);
      } catch (_) {}
    });
    _refreshTimer = Timer.periodic(const Duration(seconds: 3), (_) {
      _loadQuietly();
    });
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    _outCtrl.dispose();
    _retCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final s = context.read<AppState>();
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final detail = await s.loadRequestDetail(widget.requestId);
      final vehicles = await s.loadDriverVehicles();
      if (!mounted) return;

      final statusUpper = (detail.status ?? '').toUpperCase();
      final myOfferStatusUpper = (detail.myOffer?.status ?? '').toUpperCase();
      final isMyOfferAccepted = myOfferStatusUpper == 'SELECTED' ||
          myOfferStatusUpper == 'ACCEPTED' ||
          s.myRides.any((r) => r.id == widget.requestId);
      final isBooked = statusUpper == 'BOOKED' ||
          statusUpper == 'IN_PROGRESS' ||
          statusUpper == 'DRIVER_EN_ROUTE' ||
          statusUpper == 'DRIVER_ARRIVED' ||
          statusUpper == 'TRIP_STARTED';

      if (isBooked && isMyOfferAccepted) {
        context.go('/trip/${widget.requestId}');
        return;
      }

      setState(() {
        _request = detail;
        _vehicles = vehicles;
        _loading = false;
        final approved = vehicles.where((v) => s.isVehicleApproved(v)).toList();
        if (_draft.vehicleId == null && approved.isNotEmpty) {
          final pref = s.primaryVehicleId;
          _draft.vehicleId = (pref != null && approved.any((v) => v.id == pref))
              ? pref
              : approved.first.id;
        }
        for (final r in detail.requiredOptions) {
          _draft.selectedOptions.add(r);
        }
        if ((detail.signage ?? '').trim().isNotEmpty) {
          _draft.selectedOptions.add('name_sign');
        }
        final existing = detail.myOffer;
        if (existing != null) {
          _draft.outboundPrice =
              existing.outboundPrice ?? existing.bidAmount;
          _draft.returnPrice = existing.returnPrice;
          _draft.validForSeconds = existing.validForSeconds;
          _draft.vehicleId = existing.vehicleId ?? _draft.vehicleId;
          _draft.selectedOptions = {...existing.selectedOptions};
          for (final r in detail.requiredOptions) {
            _draft.selectedOptions.add(r);
          }
          if ((detail.signage ?? '').trim().isNotEmpty) {
            _draft.selectedOptions.add('name_sign');
          }
          _outCtrl.text = (_draft.outboundPrice ?? 0).toStringAsFixed(0);
          if (detail.isRoundTrip && _draft.returnPrice != null) {
            _retCtrl.text = _draft.returnPrice!.toStringAsFixed(0);
          }
        }
        if (vehicles.isNotEmpty) {
          final isVehicleValid = _draft.vehicleId != null &&
              vehicles.any((v) => v.id == _draft.vehicleId);
          if (!isVehicleValid) {
            _draft.vehicleId = (s.primaryVehicleId != null &&
                    vehicles.any((v) => v.id == s.primaryVehicleId))
                ? s.primaryVehicleId
                : vehicles.first.id;
          }
        }
        final saved = s.offerDraftFor(widget.requestId);
        if (saved != null && existing == null) {
          _draft = saved.copy();
          if (_draft.outboundPrice != null) {
            _outCtrl.text = _draft.outboundPrice!.toStringAsFixed(
              _draft.outboundPrice! % 1 == 0 ? 0 : 2,
            );
          }
          if (_draft.returnPrice != null) {
            _retCtrl.text = _draft.returnPrice!.toStringAsFixed(
              _draft.returnPrice! % 1 == 0 ? 0 : 2,
            );
          }
        }
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = cleanErrorMessage(e);
      });
    }
  }

  Future<void> _loadQuietly() async {
    if (!mounted || _loading || _submitting || _withdrawing) return;
    try {
      final s = context.read<AppState>();
      final detail = await s.loadRequestDetail(widget.requestId);
      if (!mounted) return;

      final statusUpper = (detail.status ?? '').toUpperCase();
      final myOfferStatusUpper = (detail.myOffer?.status ?? '').toUpperCase();
      final isMyOfferAccepted = myOfferStatusUpper == 'SELECTED' ||
          myOfferStatusUpper == 'ACCEPTED' ||
          s.myRides.any((r) => r.id == widget.requestId);
      final isBooked = statusUpper == 'BOOKED' ||
          statusUpper == 'IN_PROGRESS' ||
          statusUpper == 'DRIVER_EN_ROUTE' ||
          statusUpper == 'DRIVER_ARRIVED' ||
          statusUpper == 'TRIP_STARTED';

      if (isBooked && isMyOfferAccepted) {
        context.go('/trip/${widget.requestId}');
        return;
      }

      if (_request?.status != detail.status ||
          _request?.myOffer?.status != detail.myOffer?.status) {
        setState(() {
          _request = detail;
        });
      }
    } catch (_) {}
  }

  void _persistDraft() {
    final s = context.read<AppState>();
    _draft.outboundPrice = double.tryParse(_outCtrl.text.trim());
    if (_request?.isRoundTrip == true) {
      _draft.returnPrice = double.tryParse(_retCtrl.text.trim());
    } else {
      _draft.returnPrice = null;
    }
    s.saveOfferDraft(widget.requestId, _draft);
  }

  String? _validate() {
    _persistDraft();
    final s = context.read<AppState>();
    final approved = _vehicles.where((v) => s.isVehicleApproved(v)).toList();
    if (approved.isEmpty) {
      return s.profileHoldReason ?? 'No approved vehicle available for ride offers.';
    }
    if (_draft.vehicleId == null || !approved.any((v) => v.id == _draft.vehicleId)) {
      return 'Select an approved vehicle';
    }
    if (_draft.validForSeconds == null) return 'Select offer validity';
    final out = _draft.outboundPrice;
    if (out == null || out <= 0) return 'Enter a valid A → B price';
    final req = _request;
    if (req != null && req.isRoundTrip) {
      final ret = _draft.returnPrice;
      if (ret == null || ret < 0) return 'Enter a valid B → A price';
    }
    final pricing = req?.pricing?.forVehicleClass(
      approved.firstWhere((v) => v.id == _draft.vehicleId).vehicleClass,
    );
    if (req != null &&
        pricing != null &&
        pricing.minBid > 0 &&
        pricing.maxBid > pricing.minBid) {
      final total = _draft.totalPrice;
      if (total < pricing.minBid - 0.001) {
        return 'Offer cannot be lower than minimum eligible ${MoneyFormat.formatFlexible(pricing.minBid, req.currency)}';
      }
      if (total > pricing.maxBid + 0.001) {
        return 'Offer cannot exceed maximum eligible ${MoneyFormat.formatFlexible(pricing.maxBid, req.currency)}';
      }
    }
    for (final r in req?.requiredOptions ?? const <String>[]) {
      if (!_draft.selectedOptions.contains(r)) {
        return 'Required option missing: $r';
      }
    }
    if ((req?.signage ?? '').trim().isNotEmpty &&
        !_draft.selectedOptions.contains('name_sign')) {
      return 'Name sign is required for this passenger';
    }
    return null;
  }

  Future<void> _onSkip() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Skip this request?'),
        content: const Text(
          'It will be removed from your queue. The passenger request stays open for other drivers.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Skip', style: TextStyle(color: GtColors.brand)),
          ),
        ],
      ),
    );
    if (confirm != true || !mounted) return;
    final s = context.read<AppState>();
    try {
      final nextId = await s.skipRequest(widget.requestId);
      if (!mounted) return;
      if (nextId != null) {
        context.go('/request/$nextId');
      } else {
        context.go('/');
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Request skipped')),
        );
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not skip: ${cleanErrorMessage(e)}')),
      );
    }
  }

  Future<void> _submitOffer() async {
    final s = context.read<AppState>();
    if (s.requiresStripePayouts) {
      await StripeInstructionsSheet.show(context);
      return;
    }
    if (!s.canSubmitOffers) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            s.profileHoldReason ??
                'Your profile is on hold. You cannot submit offers right now.',
          ),
        ),
      );
      return;
    }
    final req = _request;
    if (req == null || _submitting) return;
    final err = _validate();
    if (err != null) {
      setState(() => _offerError = err);
      return;
    }
    setState(() {
      _offerError = null;
      _submitting = true;
    });
    try {
      final approved = _vehicles.where((v) => s.isVehicleApproved(v)).toList();
      final vehicle =
          approved.where((v) => v.id == _draft.vehicleId).firstOrNull ??
              (approved.isNotEmpty ? approved.first : null);
      if (vehicle == null) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              s.profileHoldReason ??
                  'No approved vehicle available for ride offers.',
            ),
          ),
        );
        return;
      }
      _draft.vehicleId = vehicle.id;
      final submitted = await Navigator.of(context).push<bool>(
        MaterialPageRoute(
          builder: (_) => OfferReviewScreen(
            request: req,
            draft: _draft,
            vehicle: vehicle,
          ),
        ),
      );
      if (submitted == true && mounted) {
        context.go('/');
        return;
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }


  Future<void> _withdraw() async {
    final offer = _request?.myOffer;
    if (offer == null) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Withdraw this offer?'),
        content: const Text(
          'The passenger will no longer see this offer. You can submit a new one while the request is open.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Keep offer'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text(
              'Withdraw',
              style: TextStyle(color: GtColors.brand),
            ),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _withdrawing = true);
    try {
      await context.read<AppState>().withdrawOffer(offer.id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Offer withdrawn')),
      );
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(cleanErrorMessage(e))),
      );
    } finally {
      if (mounted) setState(() => _withdrawing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(
        body: Center(child: CircularProgressIndicator()),
      );
    }
    if (_error != null || _request == null) {
      final isStripeError = _error != null &&
          (_error!.toLowerCase().contains('stripe') ||
              _error!.toLowerCase().contains('payout'));
      if (isStripeError) {
        return Scaffold(
          appBar: AppBar(
            leading: IconButton(
              icon: const Icon(Icons.arrow_back),
              onPressed: () => context.go('/'),
            ),
          ),
          body: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: _StripeErrorCard(
                error: _error!,
                onReload: _load,
              ),
            ),
          ),
        );
      }
      return Scaffold(
        appBar: AppBar(
          leading: IconButton(
            icon: const Icon(Icons.arrow_back),
            onPressed: () => context.go('/'),
          ),
        ),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _error ?? 'Request unavailable',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                GtGreenButton(
                    label: 'Back to requests', onPressed: () => context.go('/')),
              ],
            ),
          ),
        ),
      );
    }

    final req = _request!;
    final s = context.watch<AppState>();
    final age = driverRequestAgeLabel(req);
    final currency = req.currency;
    final hasActiveOffer = req.hasOffer && req.myOffer != null;

    final statusUpper = (req.status ?? '').toUpperCase();
    final offerStatusUpper = (req.myOffer?.status ?? '').toUpperCase();
    final isRequestCompleted = statusUpper == 'COMPLETED';
    final isRequestCancelled = statusUpper.contains('CANCEL');
    final isRequestExpired = statusUpper == 'EXPIRED';
    final isRequestClosed =
        isRequestCompleted || isRequestCancelled || isRequestExpired;

    final isOfferCompleted = offerStatusUpper == 'COMPLETED';
    final isOfferCancelled = offerStatusUpper.contains('CANCEL');
    final isOfferExpired = offerStatusUpper == 'EXPIRED';

    final isCompleted = isRequestCompleted || isOfferCompleted;
    final isCancelled =
        isRequestCancelled || (isOfferCancelled && isRequestClosed);
    final isExpired = isRequestExpired;
    final isClosed = isRequestClosed;

    final isMyOfferAccepted = offerStatusUpper == 'SELECTED' ||
        offerStatusUpper == 'ACCEPTED' ||
        s.myRides.any((r) => r.id == req.id);
    final isBooked = statusUpper == 'BOOKED' ||
        statusUpper == 'IN_PROGRESS' ||
        statusUpper == 'DRIVER_EN_ROUTE' ||
        statusUpper == 'DRIVER_ARRIVED' ||
        statusUpper == 'TRIP_STARTED';
    final isPaymentPending = statusUpper == 'PAYMENT_PENDING';

    if (isBooked && isMyOfferAccepted) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) context.go('/trip/${req.id}');
      });
    }

    final selectedRoute = (_selectedRouteIndex >= 0 &&
            _selectedRouteIndex < _availableRoutes.length)
        ? _availableRoutes[_selectedRouteIndex]
        : null;
    final String currentDistanceLabel;
    final hasReqDistance = req.distance.isNotEmpty &&
        req.distance != '—' &&
        req.distance != '0 km' &&
        req.distance != '0.0 km';
    final hasReqDuration = req.duration.isNotEmpty && req.duration != '—';

    if (_selectedRouteIndex > 0 && selectedRoute != null) {
      final km = selectedRoute.distanceKm;
      final kmStr = km == km.roundToDouble()
          ? '${km.round()} km'
          : '${km.toStringAsFixed(1)} km';
      final mins = selectedRoute.durationMin;
      final durStr = mins >= 60
          ? '~ ${mins ~/ 60} h ${mins % 60} min'
          : '~ $mins min';
      if (req.isRoundTrip) {
        currentDistanceLabel = '$kmStr × 2 · $durStr × 2';
      } else {
        currentDistanceLabel = '$kmStr · $durStr';
      }
    } else if (hasReqDistance && hasReqDuration) {
      final d = req.isRoundTrip && !req.distance.contains('×')
          ? '${req.distance} × 2'
          : req.distance;
      final t = req.isRoundTrip && !req.duration.contains('×')
          ? '${req.duration} × 2'
          : req.duration;
      currentDistanceLabel = '$d · $t';
    } else if (selectedRoute != null) {
      final km = selectedRoute.distanceKm;
      final kmStr = km == km.roundToDouble()
          ? '${km.round()} km'
          : '${km.toStringAsFixed(1)} km';
      final mins = selectedRoute.durationMin;
      final durStr = mins >= 60
          ? '~ ${mins ~/ 60} h ${mins % 60} min'
          : '~ $mins min';
      if (req.isRoundTrip) {
        currentDistanceLabel = '$kmStr × 2 · $durStr × 2';
      } else {
        currentDistanceLabel = '$kmStr · $durStr';
      }
    } else {
      currentDistanceLabel = '${req.distance} · ${req.duration}';
    }

    if (_mapFullscreen && req.fromLat != null && req.fromLng != null) {
      return Scaffold(
        body: SafeArea(
          child: SizedBox.expand(
            child: GtGoogleRouteMap(
              fromLat: req.fromLat!,
              fromLng: req.fromLng!,
              fromLabel: req.from,
              toLat: req.toLat,
              toLng: req.toLng,
              toLabel: req.to,
              distanceLabel: currentDistanceLabel,
              height: MediaQuery.of(context).size.height,
              canExpand: false,
              interactive: true,
              bundleId: 'com.canride.driver',
              initialRouteIndex: _selectedRouteIndex,
              enableRouteSelection: true,
              onRoutesLoaded: (routes) {
                if (mounted && _availableRoutes.length != routes.length) {
                  setState(() => _availableRoutes = routes);
                }
              },
              onRouteSelected: (route) {
                final idx = _availableRoutes.indexWhere((r) => r.id == route.id);
                if (mounted && idx >= 0 && idx != _selectedRouteIndex) {
                  setState(() => _selectedRouteIndex = idx);
                }
              },
              onBack: () => setState(() => _mapFullscreen = false),
            ),
          ),
        ),
      );
    }

    return Scaffold(
      backgroundColor: GtColors.bgGrey,
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 4, 12, 4),
              child: Row(
                children: [
                  IconButton(
                    onPressed: () {
                      _persistDraft();
                      context.go('/');
                    },
                    icon: const Icon(Icons.chevron_left, size: 32),
                  ),
                  Expanded(
                    child: Column(
                      children: [
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              req.displayId,
                              style: const TextStyle(
                                fontWeight: FontWeight.w800,
                                fontSize: 16,
                              ),
                            ),
                            const SizedBox(width: 8),
                            ServiceTypeBadge(serviceType: req.serviceType, compact: true),
                          ],
                        ),
                        if (age.isNotEmpty)
                          Text(
                            age,
                            style: const TextStyle(
                              color: GtColors.textSecondary,
                              fontSize: 12,
                            ),
                          ),
                      ],
                    ),
                  ),
                  if (req.myOffer == null &&
                      !isClosed &&
                      !isBooked &&
                      !isPaymentPending)
                    Material(
                      color: GtColors.brand,
                      borderRadius: BorderRadius.circular(10),
                      child: InkWell(
                        onTap: _onSkip,
                        borderRadius: BorderRadius.circular(10),
                        child: const Padding(
                          padding:
                              EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                          child: Row(
                            children: [
                              Text(
                                'Skip',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              SizedBox(width: 4),
                              Icon(Icons.skip_next, color: Colors.white, size: 18),
                            ],
                          ),
                        ),
                      ),
                    )
                  else
                    const SizedBox(width: 48),
                ],
              ),
            ),
            Expanded(
              child: RefreshIndicator(
                color: GtColors.brand,
                onRefresh: _load,
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                  children: [
                  _TripSchedule(request: req),
                  const SizedBox(height: 14),
                  _RouteBlock(
                    request: req,
                    selectedRoute: _selectedRouteIndex > 0 ? selectedRoute : null,
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'Passenger information',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      _Chip(label: 'Adults × ${req.passengers}'),
                      ..._childSeatChips(req),
                      if ((req.flight ?? '').trim().isNotEmpty)
                        _Chip(
                          label: 'Flight ${req.flight!.trim()}',
                          icon: Icons.flight,
                        ),
                      if ((req.returnFlight ?? '').trim().isNotEmpty)
                        _Chip(
                          label: 'Return flight ${req.returnFlight!.trim()}',
                          icon: Icons.flight_land,
                        ),
                      if ((req.signage ?? '').trim().isNotEmpty)
                        _Chip(
                          label: 'Name sign: ${req.signage!.trim()}',
                          icon: Icons.badge_outlined,
                        ),
                      for (final o in req.requiredOptions)
                        if (o != 'name_sign')
                          _Chip(label: o.replaceAll('_', ' ')),
                    ],
                  ),
                  if ((req.comment ?? '').trim().isNotEmpty) ...[
                    const SizedBox(height: 14),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: GtColors.border),
                      ),
                      child: Text(
                        req.comment!.trim(),
                        style: const TextStyle(fontSize: 14),
                      ),
                    ),
                  ],
                  const SizedBox(height: 16),
                  const Text(
                    'Preferred vehicle category',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Passenger preference — all eligible drivers can submit an offer.',
                    style: TextStyle(
                      fontSize: 12,
                      color: GtColors.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final c in (req.vehicleClassIds.isEmpty
                          ? req.vehicleNeed.split(',').map((s) => s.trim()).where((s) => s.isNotEmpty)
                          : req.vehicleClassIds))
                        _Chip(
                          label: GtVehicleChips.formatLabel(c),
                          icon: GtVehicleChips.vehicleIcon(c),
                        ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  if (req.fromLat != null && req.fromLng != null)
                    // Fixed-height SizedBox prevents ListView from remeasuring
                    // the PlatformView on every scroll frame.
                    SizedBox(
                      height: 220,
                      child: GtGoogleRouteMap(
                        fromLat: req.fromLat!,
                        fromLng: req.fromLng!,
                        fromLabel: req.from,
                        toLat: req.toLat,
                        toLng: req.toLng,
                        toLabel: req.to,
                        distanceLabel: currentDistanceLabel,
                        height: 220,
                        canExpand: false,
                        interactive: false,
                        expandedHeight: 390,
                        bundleId: 'com.canride.driver',
                        initialRouteIndex: _selectedRouteIndex,
                        enableRouteSelection: true,
                        onRoutesLoaded: (routes) {
                          if (mounted && _availableRoutes.length != routes.length) {
                            setState(() => _availableRoutes = routes);
                          }
                        },
                        onRouteSelected: (route) {
                          final idx =
                              _availableRoutes.indexWhere((r) => r.id == route.id);
                          if (mounted && idx >= 0 && idx != _selectedRouteIndex) {
                            setState(() => _selectedRouteIndex = idx);
                          }
                        },
                        onFullscreen: () =>
                            setState(() => _mapFullscreen = true),
                      ),
                    )
                  else
                    Container(
                      height: 120,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: GtColors.bgGrey,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: GtColors.border),
                      ),
                      child: const Text(
                        'Pickup coordinates unavailable',
                        style: TextStyle(color: GtColors.textSecondary),
                      ),
                    ),
                  if (hasActiveOffer && !isBooked && !isPaymentPending) ...[
                    const SizedBox(height: 16),
                    Builder(
                      builder: (_) {
                        final myOffer = req.myOffer!;
                        final offered = myOffer.bidAmount;
                        // The rate frozen on the offer, not today's rule.
                        final pct = myOffer.platformCommissionPct ??
                            req.pricing?.platformCommissionPct ??
                            kDefaultCommissionPct;
                        final fee = commissionOn(offered, pct);
                        final driverReceives = ((offered - fee) * 100).roundToDouble() / 100.0;

                        return Container(
                          padding: const EdgeInsets.all(16),
                          decoration: BoxDecoration(
                            color: Colors.white,
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(
                              color: const Color(0xFFC8E6C9),
                              width: 1.5,
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 8,
                                      vertical: 4,
                                    ),
                                    decoration: BoxDecoration(
                                      color: isCompleted
                                          ? const Color(0xFFEAF7EE)
                                          : ((isCancelled || isRequestExpired || isOfferExpired)
                                              ? const Color(0xFFFDE8E8)
                                              : const Color(0xFFEAF7EE)),
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                    child: Text(
                                      isCompleted
                                          ? 'COMPLETED'
                                          : (isCancelled
                                              ? 'CANCELLED'
                                              : (isRequestExpired
                                                  ? 'REQUEST EXPIRED'
                                                  : (isOfferExpired
                                                      ? 'OFFER EXPIRED'
                                                      : 'OFFER ACTIVE'))),
                                      style: TextStyle(
                                        color: (isCancelled || isRequestExpired || isOfferExpired)
                                            ? GtColors.red
                                            : GtColors.green,
                                        fontWeight: FontWeight.w800,
                                        fontSize: 11,
                                      ),
                                    ),
                                  ),
                                  const Spacer(),
                                  Text(
                                    formatStatus(isCompleted ? 'COMPLETED' : myOffer.status),
                                    style: TextStyle(
                                      color: (isCancelled || isRequestExpired || isOfferExpired)
                                          ? GtColors.red
                                          : (isCompleted
                                              ? GtColors.green
                                              : GtColors.textSecondary),
                                      fontWeight: FontWeight.w600,
                                      fontSize: 12,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 12),
                              _offerCostRow('Your offered fare', offered, currency),
                              const SizedBox(height: 4),
                              _offerCostRow(
                                'Marketplace fee (${formatPct(pct)})',
                                -fee,
                                currency,
                                subtitle: 'Deducted from your offer',
                              ),
                              const Padding(
                                padding: EdgeInsets.symmetric(vertical: 6),
                                child: Divider(height: 1),
                              ),
                              _offerCostRow(
                                'YOU WILL RECEIVE',
                                driverReceives,
                                currency,
                                isTotal: true,
                                totalColor: GtColors.green,
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ],
                  if (isBooked) ...[
                    const SizedBox(height: 16),
                    if (isMyOfferAccepted) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(20),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: GtColors.green, width: 2),
                          boxShadow: [
                            BoxShadow(
                              color: GtColors.green.withValues(alpha: 0.12),
                              blurRadius: 10,
                              offset: const Offset(0, 4),
                            ),
                          ],
                        ),
                        child: Column(
                          children: [
                            const Icon(
                              Icons.check_circle_rounded,
                              color: GtColors.green,
                              size: 52,
                            ),
                            const SizedBox(height: 12),
                            const Text(
                              'Ride Booked & Payment Received!',
                              style: TextStyle(
                                fontSize: 18,
                                fontWeight: FontWeight.w800,
                                color: GtColors.text,
                              ),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 8),
                            const Text(
                              'The passenger has completed payment and confirmed your offer. Tap below to view your scheduled trip.',
                              style: TextStyle(
                                fontSize: 13,
                                color: GtColors.textSecondary,
                                height: 1.4,
                              ),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 16),
                            GtGreenButton(
                              label: 'View Trip Details',
                              onPressed: () => context.go('/trip/${req.id}'),
                            ),
                          ],
                        ),
                      ),
                    ] else ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(20),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: GtColors.border),
                        ),
                        child: Column(
                          children: [
                            const Icon(
                              Icons.info_outline_rounded,
                              color: GtColors.textSecondary,
                              size: 48,
                            ),
                            const SizedBox(height: 12),
                            const Text(
                              'Ride No Longer Available',
                              style: TextStyle(
                                fontSize: 17,
                                fontWeight: FontWeight.w700,
                                color: GtColors.text,
                              ),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 8),
                            const Text(
                              'Another offer was selected and booked by the passenger for this ride.',
                              style: TextStyle(
                                fontSize: 13,
                                color: GtColors.textSecondary,
                                height: 1.4,
                              ),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 16),
                            GtGreenButton(
                              label: 'Back to Dashboard',
                              onPressed: () => context.go('/'),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ] else if (isPaymentPending) ...[
                    const SizedBox(height: 16),
                    if (offerStatusUpper == 'SELECTED') ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(18),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFFF9E6),
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(
                            color: const Color(0xFFE6B800),
                            width: 1.5,
                          ),
                        ),
                        child: const Column(
                          children: [
                            SizedBox(
                              width: 32,
                              height: 32,
                              child: CircularProgressIndicator(
                                strokeWidth: 3,
                                color: Color(0xFFE6B800),
                              ),
                            ),
                            SizedBox(height: 12),
                            Text(
                              'Offer Accepted — Payment Pending',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w800,
                                color: Color(0xFF6B5000),
                              ),
                              textAlign: TextAlign.center,
                            ),
                            SizedBox(height: 6),
                            Text(
                              'The passenger has selected your offer and is completing payment. This screen will update automatically as soon as payment is confirmed.',
                              style: TextStyle(
                                fontSize: 13,
                                color: Color(0xFF8A6D00),
                                height: 1.35,
                              ),
                              textAlign: TextAlign.center,
                            ),
                          ],
                        ),
                      ),
                    ] else ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(18),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: GtColors.border),
                        ),
                        child: const Column(
                          children: [
                            Icon(
                              Icons.hourglass_empty_rounded,
                              color: GtColors.textSecondary,
                              size: 40,
                            ),
                            SizedBox(height: 10),
                            Text(
                              'Payment in Progress',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            SizedBox(height: 6),
                            Text(
                              'The passenger is currently completing payment on another offer.',
                              style: TextStyle(
                                fontSize: 13,
                                color: GtColors.textSecondary,
                              ),
                              textAlign: TextAlign.center,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ] else if (!isClosed) ...[
                    const SizedBox(height: 16),
                    if (s.hasExpiredDocuments) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: Colors.red.shade50,
                          border: Border.all(color: Colors.red.shade300),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(Icons.error_outline, color: Colors.red.shade800, size: 24),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    'Documents Expired',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 15,
                                      color: Colors.red.shade900,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              s.profileHoldReason ??
                                  'One or more of your documents have expired. Please re-upload updated documents to regain eligibility.',
                              style: TextStyle(
                                fontSize: 13,
                                color: Colors.red.shade900,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: double.infinity,
                              child: OutlinedButton.icon(
                                onPressed: () => context.push('/onboarding/documents'),
                                icon: const Icon(Icons.description_outlined, size: 18),
                                label: const Text('Update Documents'),
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: Colors.red.shade900,
                                  side: BorderSide(color: Colors.red.shade300),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ] else if (s.hasReuploadRequest) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: Colors.amber.shade50,
                          border: Border.all(color: Colors.amber.shade300),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(Icons.assignment_late_outlined, color: Colors.amber.shade900, size: 24),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    'Document Resubmission Required',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 15,
                                      color: Colors.amber.shade900,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              s.profileHoldReason ??
                                  'Document review requested a new upload. Please re-upload the requested documents.',
                              style: TextStyle(
                                fontSize: 13,
                                color: Colors.amber.shade900,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: double.infinity,
                              child: OutlinedButton.icon(
                                onPressed: () => context.push('/onboarding/documents'),
                                icon: const Icon(Icons.description_outlined, size: 18),
                                label: const Text('Review Documents'),
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: Colors.amber.shade900,
                                  side: BorderSide(color: Colors.amber.shade400),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ] else if (s.isProfileOnHold) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: Colors.amber.shade50,
                          border: Border.all(color: Colors.amber.shade300),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  Icons.pause_circle_outline,
                                  color: Colors.amber.shade900,
                                  size: 24,
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    'Profile On Hold — Review in Progress',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 15,
                                      color: Colors.amber.shade900,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              s.profileHoldReason ??
                                  'Your resubmitted document is currently under review by our admin team. While on hold, sending offers to passengers is paused until verified.',
                              style: TextStyle(
                                fontSize: 13,
                                color: Colors.amber.shade900,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: double.infinity,
                              child: OutlinedButton.icon(
                                onPressed: () => context.push('/onboarding/documents'),
                                icon: const Icon(Icons.description_outlined, size: 18),
                                label: const Text('View Documents Status'),
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: Colors.amber.shade900,
                                  side: BorderSide(color: Colors.amber.shade400),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ] else if (!s.hasApprovedVehicle) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: Colors.amber.shade50,
                          border: Border.all(color: Colors.amber.shade300),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  Icons.directions_car_outlined,
                                  color: Colors.amber.shade900,
                                  size: 24,
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    s.hasPendingVehicleApproval
                                        ? 'Vehicle Approval Pending'
                                        : (s.hasPendingVehicleInspection
                                            ? 'Vehicle Inspection Pending'
                                            : 'Approved Vehicle Required'),
                                    style: TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 15,
                                      color: Colors.amber.shade900,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              s.profileHoldReason ??
                                  'Your vehicle approval is currently pending admin review. You cannot submit offers until your vehicle is approved.',
                              style: TextStyle(
                                fontSize: 13,
                                color: Colors.amber.shade900,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: double.infinity,
                              child: OutlinedButton.icon(
                                onPressed: () => context.push('/settings/vehicles'),
                                icon: const Icon(Icons.directions_car_filled_outlined, size: 18),
                                label: const Text('Manage Vehicles'),
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: Colors.amber.shade900,
                                  side: BorderSide(color: Colors.amber.shade400),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ] else if (!s.isActivated || s.approvalStatus.toUpperCase() != 'APPROVED') ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: Colors.amber.shade50,
                          border: Border.all(color: Colors.amber.shade300),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  Icons.account_circle_outlined,
                                  color: Colors.amber.shade900,
                                  size: 24,
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    'Activation Required',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 15,
                                      color: Colors.amber.shade900,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              s.profileHoldReason ??
                                  'You will be able to offer your price after activation. Please complete your profile verification.',
                              style: TextStyle(
                                fontSize: 13,
                                color: Colors.amber.shade900,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: double.infinity,
                              child: OutlinedButton.icon(
                                onPressed: () => context.push('/onboarding/profile'),
                                icon: const Icon(Icons.person_outline, size: 18),
                                label: const Text('Complete Profile'),
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: Colors.amber.shade900,
                                  side: BorderSide(color: Colors.amber.shade400),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ] else if (s.requiresStripePayouts) ...[
                      _StripeBiddingGateCard(
                        s: s,
                        req: req,
                        onVerificationDone: _load,
                      ),
                    ] else ...[
                      if (isOfferExpired && !isRequestClosed) ...[
                        Container(
                          width: double.infinity,
                          margin: const EdgeInsets.only(bottom: 12),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 10,
                          ),
                          decoration: BoxDecoration(
                            color: const Color(0xFFFEF3C7),
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: const Color(0xFFFCD34D)),
                          ),
                          child: const Row(
                            children: [
                              Icon(Icons.info_outline,
                                  color: Color(0xFFD97706), size: 18),
                              SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  'Your previous offer expired. The passenger is still accepting offers — you can submit a new offer below.',
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: Color(0xFF92400E),
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                      InlineOfferForm(
                        request: req,
                        vehicles: s.approvedVehicles,
                        draft: _draft,
                        outCtrl: _outCtrl,
                        retCtrl: _retCtrl,
                        submitting: _submitting,
                        existingOffer: req.myOffer,
                        error: _offerError,
                        onChanged: () {
                          _persistDraft();
                          setState(() => _offerError = null);
                        },
                        onSubmit: _submitOffer,
                      ),
                    ],
                    if (req.myOffer != null && (req.myOffer!.isActive)) ...[
                      const SizedBox(height: 14),
                      SizedBox(
                        width: double.infinity,
                        height: 48,
                        child: OutlinedButton.icon(
                          onPressed: (_submitting || _withdrawing) ? null : _withdraw,
                          icon: _withdrawing
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: GtColors.brand,
                                  ),
                                )
                              : const Icon(Icons.delete_outline, size: 18),
                          label: Text(
                            _withdrawing ? 'Withdrawing…' : 'Withdraw offer',
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: GtColors.brand,
                            side: const BorderSide(color: GtColors.brand, width: 1.5),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(14),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ] else if (isCompleted) ...[
                    const SizedBox(height: 16),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                          horizontal: 16, vertical: 14),
                      decoration: BoxDecoration(
                        color: const Color(0xFFEAF7EE),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                            color: GtColors.green.withValues(alpha: 0.3)),
                      ),
                      child: const Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.check_circle_rounded,
                              color: GtColors.green, size: 20),
                          SizedBox(width: 8),
                          Text(
                            'This ride has been completed',
                            style: TextStyle(
                              color: GtColors.green,
                              fontWeight: FontWeight.w700,
                              fontSize: 14,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ] else if (isCancelled) ...[
                    const SizedBox(height: 16),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                          horizontal: 16, vertical: 14),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFDE8E8),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                            color: GtColors.red.withValues(alpha: 0.3)),
                      ),
                      child: const Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.cancel_rounded,
                              color: GtColors.red, size: 20),
                          SizedBox(width: 8),
                          Text(
                            'This ride was cancelled',
                            style: TextStyle(
                              color: GtColors.red,
                              fontWeight: FontWeight.w700,
                              fontSize: 14,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ] else if (isExpired) ...[
                    const SizedBox(height: 16),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                          horizontal: 16, vertical: 14),
                      decoration: BoxDecoration(
                        color: const Color(0xFFF2F2F7),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: GtColors.border),
                      ),
                      child: const Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.timer_off_outlined,
                              color: GtColors.textSecondary, size: 20),
                          SizedBox(width: 8),
                          Text(
                            'This ride request has expired',
                            style: TextStyle(
                              color: GtColors.textSecondary,
                              fontWeight: FontWeight.w700,
                              fontSize: 14,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
        ),
      ),
    );
  }

  List<Widget> _childSeatChips(DriverRequest req) {
    final out = <Widget>[];
    final convertible = (req.childSeats['convertible'] as num?)?.toInt() ??
        (req.childSeats['child'] as num?)?.toInt() ??
        0;
    final infant = (req.childSeats['infant'] as num?)?.toInt() ?? 0;
    final booster = (req.childSeats['booster'] as num?)?.toInt() ?? 0;
    if (infant > 0) out.add(_Chip(label: 'Infant carrier × $infant'));
    if (convertible > 0) {
      out.add(_Chip(label: 'Convertible seat × $convertible'));
    }
    if (booster > 0) out.add(_Chip(label: 'Booster seat × $booster'));
    return out;
  }

  Widget _offerCostRow(
    String label,
    double amount,
    String currency, {
    bool isTotal = false,
    String? subtitle,
    Color? totalColor,
  }) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  style: TextStyle(
                    fontSize: isTotal ? 15 : 13,
                    fontWeight: isTotal ? FontWeight.w800 : FontWeight.w500,
                    color: isTotal ? (totalColor ?? GtColors.text) : GtColors.textSecondary,
                  ),
                ),
                if (subtitle != null) ...[
                  const SizedBox(height: 2),
                  Text(
                    subtitle,
                    style: const TextStyle(
                      fontSize: 11,
                      color: GtColors.textMuted,
                    ),
                  ),
                ],
              ],
            ),
          ),
          Text(
            MoneyFormat.formatFlexible(amount, currency),
            style: TextStyle(
              fontSize: isTotal ? 16 : 13,
              fontWeight: isTotal ? FontWeight.w800 : FontWeight.w700,
              color: isTotal
                  ? (totalColor ?? GtColors.green)
                  : (amount < 0 ? GtColors.textSecondary : GtColors.text),
            ),
          ),
        ],
      ),
    );
  }
}

class _TripSchedule extends StatelessWidget {
  const _TripSchedule({required this.request});
  final DriverRequest request;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                request.datetimeLabel,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            if (request.flightWait != null)
              _WaitChip(label: request.flightWait!, emphasize: true),
            if (request.pickupWaitMin != null && request.flightWait == null)
              _WaitChip(label: '${request.pickupWaitMin} min'),
          ],
        ),
        if (request.isRoundTrip) ...[
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(
              color: const Color(0xFFFFF3CD),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: const Color(0xFFE6B800), width: 0.8),
            ),
            child: Row(
              children: [
                const Icon(Icons.swap_vert_rounded,
                    size: 16, color: Color(0xFF8A6900)),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    request.returnDatetimeLabel != null
                        ? 'Return: ${request.returnDatetimeLabel!}'
                        : 'Return trip (Round trip)',
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 12.5,
                      color: Color(0xFF6B5000),
                    ),
                  ),
                ),
                if (request.returnWaitMin != null)
                  _WaitChip(label: '${request.returnWaitMin} min'),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

class _WaitChip extends StatelessWidget {
  const _WaitChip({required this.label, this.emphasize = false});
  final String label;
  final bool emphasize;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: emphasize ? const Color(0xFFE8F1FB) : GtColors.bgGrey,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: GtColors.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (emphasize) ...[
            const Icon(Icons.flight, size: 14, color: Color(0xFF2F6FED)),
            const SizedBox(width: 4),
          ],
          Text(label, style: const TextStyle(fontSize: 12)),
          const SizedBox(width: 2),
          const Icon(Icons.info_outline, size: 14, color: GtColors.textMuted),
        ],
      ),
    );
  }
}

class _RouteBlock extends StatelessWidget {
  const _RouteBlock({
    required this.request,
    this.selectedRoute,
  });
  final DriverRequest request;
  final GtRouteOption? selectedRoute;

  @override
  Widget build(BuildContext context) {
    final routeDist = selectedRoute != null
        ? (selectedRoute!.distanceKm == selectedRoute!.distanceKm.roundToDouble()
            ? '${selectedRoute!.distanceKm.round()} km'
            : '${selectedRoute!.distanceKm.toStringAsFixed(1)} km')
        : null;
    final routeDur = selectedRoute != null
        ? (selectedRoute!.durationMin >= 60
            ? '~ ${selectedRoute!.durationMin ~/ 60} h ${selectedRoute!.durationMin % 60} min'
            : '~ ${selectedRoute!.durationMin} min')
        : null;

    final hasReqDist = request.distance.isNotEmpty &&
        request.distance != '—' &&
        request.distance != '0 km' &&
        request.distance != '0.0 km';
    final hasReqDur = request.duration.isNotEmpty && request.duration != '—';

    final rawDistance = (selectedRoute != null && routeDist != null)
        ? routeDist
        : (hasReqDist ? request.distance : (routeDist ?? '—'));
    final rawDuration = (selectedRoute != null && routeDur != null)
        ? routeDur
        : (hasReqDur ? request.duration : (routeDur ?? '—'));

    final distanceLabel = (rawDistance.isNotEmpty &&
            rawDistance != '—' &&
            rawDistance != '0 km' &&
            rawDistance != '0.0 km')
        ? (request.isRoundTrip
            ? (rawDistance.contains('×') ? rawDistance : '$rawDistance × 2')
            : rawDistance)
        : null;

    final durationLabel = (rawDuration.isNotEmpty && rawDuration != '—')
        ? (request.isRoundTrip
            ? (rawDuration.contains('×') ? rawDuration : '$rawDuration × 2')
            : rawDuration)
        : null;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const _Marker(letter: 'A', color: Colors.black),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                request.from,
                style: const TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w500,
                  height: 1.3,
                ),
              ),
            ),
          ],
        ),
        Padding(
          padding: const EdgeInsets.only(left: 1, top: 4, bottom: 4),
          child: Row(
            children: [
              Container(
                width: 20,
                height: 20,
                decoration: BoxDecoration(
                  color: request.isRoundTrip
                      ? const Color(0xFFFFF3CD)
                      : const Color(0xFFF2F2F7),
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: request.isRoundTrip
                        ? const Color(0xFFE6B800)
                        : GtColors.border,
                    width: 0.8,
                  ),
                ),
                alignment: Alignment.center,
                child: Icon(
                  request.isRoundTrip
                      ? Icons.swap_vert_rounded
                      : Icons.arrow_downward_rounded,
                  size: 13,
                  color: request.isRoundTrip
                      ? const Color(0xFF8A6900)
                      : GtColors.textMuted,
                ),
              ),
              if (request.isRoundTrip) ...[
                const SizedBox(width: 8),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFFF3CD),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                        color: const Color(0xFFE6B800), width: 0.8),
                  ),
                  child: const Text(
                    'Return trip',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF6B5000),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const _Marker(letter: 'B', color: Colors.black),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    request.to.trim().isNotEmpty
                        ? request.to.trim()
                        : (request.isRoundTrip
                            ? 'Return to ${request.from}'
                            : 'As directed'),
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w500,
                      height: 1.3,
                      color: request.to.trim().isEmpty && request.isRoundTrip
                          ? const Color(0xFF6B5000)
                          : null,
                    ),
                  ),
                  if (request.isRoundTrip && request.to.trim().isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Padding(
                          padding: EdgeInsets.only(top: 2),
                          child: Icon(
                            Icons.keyboard_return_rounded,
                            size: 14,
                            color: Color(0xFF8A6900),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Expanded(
                          child: Text(
                            'Return to ${request.from}',
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: Color(0xFF6B5000),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
        // Separate chips for Distance and Duration
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (request.isRoundTrip)
              _Chip(
                label: request.returnDatetimeLabel != null
                    ? 'Return: ${request.returnDatetimeLabel!}'
                    : 'Return trip',
                icon: Icons.swap_vert_rounded,
                backgroundColor: const Color(0xFFFFF3CD),
                textColor: const Color(0xFF6B5000),
                borderColor: const Color(0xFFE6B800),
              ),
            if (distanceLabel != null)
              _Chip(
                label: distanceLabel,
                icon: Icons.straighten_rounded,
              ),
            if (durationLabel != null)
              _Chip(
                label: durationLabel,
                icon: Icons.schedule_rounded,
              ),
          ],
        ),
      ],
    );
  }
}

class _Marker extends StatelessWidget {
  const _Marker({required this.letter, required this.color});
  final String letter;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 22,
      height: 22,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      child: Text(
        letter,
        style: const TextStyle(
          color: Colors.white,
          fontSize: 12,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({
    required this.label,
    this.icon,
    this.backgroundColor,
    this.textColor,
    this.borderColor,
  });
  final String label;
  final IconData? icon;
  final Color? backgroundColor;
  final Color? textColor;
  final Color? borderColor;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
      decoration: BoxDecoration(
        color: backgroundColor ?? Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: borderColor ?? GtColors.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 15, color: textColor ?? GtColors.textSecondary),
            const SizedBox(width: 6),
          ],
          Text(
            label,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w600,
              color: textColor ?? GtColors.text,
            ),
          ),
        ],
      ),
    );
  }
}

class _StripeErrorCard extends StatefulWidget {
  const _StripeErrorCard({
    required this.error,
    required this.onReload,
  });

  final String error;
  final Future<void> Function() onReload;

  @override
  State<_StripeErrorCard> createState() => _StripeErrorCardState();
}

class _StripeErrorCardState extends State<_StripeErrorCard> {
  bool _loading = false;

  Future<void> _launch(AppState s) async {
    setState(() => _loading = true);
    try {
      await s.launchStripeVerification();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Failed to launch Stripe: ${cleanErrorMessage(e)}'),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _checkStatus(AppState s) async {
    setState(() => _loading = true);
    try {
      await s.refreshStripeStatus();
      await widget.onReload();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Status check failed: ${cleanErrorMessage(e)}'),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<AppState>();

    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: const Color(0xFF635BFF).withValues(alpha: 0.35),
          width: 1.5,
        ),
        boxShadow: [
          BoxShadow(
            color: const Color(0xFF635BFF).withValues(alpha: 0.08),
            blurRadius: 16,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: const Color(0xFF635BFF).withValues(alpha: 0.12),
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.account_balance,
                color: Color(0xFF635BFF),
                size: 36,
              ),
            ),
          ),
          const SizedBox(height: 18),
          const Text(
            'Stripe Payout Setup Required',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 18,
              fontWeight: FontWeight.w800,
              color: Color(0xFF1E1B4B),
            ),
          ),
          const SizedBox(height: 8),
          const Text(
            'To view ride details and submit price offers to passengers, please complete your one-time Stripe Express payout verification for CAD direct bank deposits.',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 13.5,
              color: Color(0xFF4B5563),
              height: 1.4,
            ),
          ),
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xFFF3F4F6),
              borderRadius: BorderRadius.circular(12),
            ),
            child: const Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'What you will need in Stripe:',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w700,
                    color: GtColors.text,
                  ),
                ),
                SizedBox(height: 6),
                Text(
                  '• Canadian bank transit & institution numbers\n• Canadian government photo ID\n• Takes ~2 minutes in secure Stripe portal',
                  style: TextStyle(
                    fontSize: 12,
                    color: Color(0xFF4B5563),
                    height: 1.35,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          if (_loading)
            const Center(
              child: Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: CircularProgressIndicator(color: Color(0xFF635BFF)),
              ),
            )
          else ...[
            FilledButton.icon(
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFF635BFF),
                foregroundColor: Colors.white,
                minimumSize: const Size.fromHeight(48),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              icon: const Icon(Icons.open_in_new, size: 18),
              label: const Text(
                'Complete Stripe Verification',
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
              ),
              onPressed: () => _launch(s),
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(44),
                foregroundColor: GtColors.text,
                side: const BorderSide(color: Color(0xFFD1D5DB)),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              icon: const Icon(Icons.refresh, size: 18),
              label: const Text(
                'Check Verification Status',
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
              ),
              onPressed: () => _checkStatus(s),
            ),
            const SizedBox(height: 6),
            TextButton(
              onPressed: () => context.go('/'),
              child: const Text(
                'Back to requests',
                style: TextStyle(color: GtColors.textSecondary),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _StripeBiddingGateCard extends StatefulWidget {
  const _StripeBiddingGateCard({
    required this.s,
    required this.req,
    required this.onVerificationDone,
  });

  final AppState s;
  final DriverRequest req;
  final Future<void> Function() onVerificationDone;

  @override
  State<_StripeBiddingGateCard> createState() => _StripeBiddingGateCardState();
}

class _StripeBiddingGateCardState extends State<_StripeBiddingGateCard> {
  bool _loading = false;

  Future<void> _launch() async {
    setState(() => _loading = true);
    try {
      await widget.s.launchStripeVerification();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Failed to launch Stripe: ${cleanErrorMessage(e)}'),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _checkStatus() async {
    setState(() => _loading = true);
    try {
      await widget.s.refreshStripeStatus();
      if (widget.s.isStripePayoutsVerified) {
        await widget.onVerificationDone();
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              behavior: SnackBarBehavior.floating,
              backgroundColor: GtColors.green,
              content: Text(
                '🎉 Stripe verified! You can now submit your offer.',
              ),
            ),
          );
        }
      } else {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Stripe verification still pending. Please complete onboarding in the browser.',
              ),
            ),
          );
        }
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Check failed: ${cleanErrorMessage(e)}')),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [
            Color(0xFF635BFF),
            Color(0xFF4F46E5),
            Color(0xFF3730A3),
          ],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(16),
        boxShadow: [
          BoxShadow(
            color: const Color(0xFF635BFF).withValues(alpha: 0.35),
            blurRadius: 14,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.2),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(
                  Icons.account_balance,
                  color: Colors.white,
                  size: 24,
                ),
              ),
              const SizedBox(width: 12),
              const Expanded(
                child: Text(
                  'Direct Payouts Setup Required',
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    fontSize: 16,
                    color: Colors.white,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          const Text(
            'To submit your price offer on this ride and receive CAD earnings directly to your bank account, please complete your one-time Stripe Express setup.',
            style: TextStyle(
              fontSize: 13,
              color: Colors.white,
              height: 1.35,
            ),
          ),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: Colors.white.withValues(alpha: 0.25),
              ),
            ),
            child: const Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Quick setup with Stripe Express:',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: Colors.white,
                  ),
                ),
                SizedBox(height: 4),
                Text(
                  '• Canadian bank transit & institution number\n• Canadian government photo ID\n• Takes ~2 minutes in secure Stripe portal',
                  style: TextStyle(
                    fontSize: 11.5,
                    color: Colors.white,
                    height: 1.35,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          if (_loading)
            const Center(
              child: Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: CircularProgressIndicator(color: Colors.white),
              ),
            )
          else ...[
            FilledButton.icon(
              style: FilledButton.styleFrom(
                backgroundColor: Colors.white,
                foregroundColor: const Color(0xFF4338CA),
                elevation: 2,
                minimumSize: const Size.fromHeight(48),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              icon: const Icon(Icons.open_in_new, size: 18),
              label: const Text(
                'Set Up Payouts to Submit Offer',
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w800),
              ),
              onPressed: _launch,
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.white,
                      side: BorderSide(
                        color: Colors.white.withValues(alpha: 0.6),
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                    icon: const Icon(Icons.refresh, size: 16),
                    label: const Text(
                      'Check Status',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    onPressed: _checkStatus,
                  ),
                ),
                const SizedBox(width: 8),
                TextButton(
                  onPressed: () => StripeInstructionsSheet.show(context),
                  child: const Text(
                    'What is required?',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: Colors.white,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
