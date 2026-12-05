import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'google_route_map_impl.dart'
    if (dart.library.html) 'google_route_map_web.dart' as map_impl;
import 'theme.dart';

/// Structured route option representing a driving directions alternative.
class GtRouteOption {
  const GtRouteOption({
    required this.id,
    required this.summary,
    required this.distanceKm,
    required this.durationMin,
    this.points = const [],
    this.isFastest = false,
  });

  final String id;
  final String summary;
  final double distanceKm;
  final int durationMin;
  final List<dynamic> points;
  final bool isFastest;
}

/// Which endpoint marker is being adjusted on the map.
enum GtRouteMapAdjustField { from, to }

/// Controller for interacting with [GtGoogleRouteMap] programmatically.
class GtRouteMapController {
  VoidCallback? _onRecenter;
  VoidCallback? _onZoomIn;
  VoidCallback? _onZoomOut;
  void Function(double lat, double lng, {double? zoom})? _onAnimateTo;

  void attachRecenter(VoidCallback? callback) => _onRecenter = callback;
  void attachZoomIn(VoidCallback? callback) => _onZoomIn = callback;
  void attachZoomOut(VoidCallback? callback) => _onZoomOut = callback;
  void attachAnimateTo(
    void Function(double lat, double lng, {double? zoom})? callback,
  ) =>
      _onAnimateTo = callback;

  void recenter() => _onRecenter?.call();
  void zoomIn() => _onZoomIn?.call();
  void zoomOut() => _onZoomOut?.call();
  void animateTo(double lat, double lng, {double? zoom}) =>
      _onAnimateTo?.call(lat, lng, zoom: zoom);
}

/// Google Maps directions preview (A → B) with interactive expansion.
class GtGoogleRouteMap extends StatefulWidget {
  const GtGoogleRouteMap({
    super.key,
    required this.fromLat,
    required this.fromLng,
    required this.fromLabel,
    this.toLat,
    this.toLng,
    this.toLabel,
    this.distanceLabel,
    this.height = 220,
    this.expandedHeight = 390,
    this.onRouteSelected,
    this.onRoutesLoaded,
    this.onRoutesLoadFailed,
    this.onRoutesLoadingChanged,
    this.routeRequestId = 0,
    this.enableRouteSelection = true,
    this.initialRouteIndex = 0,
    this.canExpand = true,
    this.isExpanded,
    this.onExpandChanged,
    this.onTap,
    this.interactive,
    this.showAddressFooter = false,
    this.bundleId,
    this.onFullscreen,
    this.onBack,
    this.controller,
    this.autoFitOnRouteSelect = true,
    this.animateRouteCar,
    this.includeSyntheticFallback = true,
    this.enableMarkerAdjust = false,
    this.adjustingField,
    this.centerPinAdjust = false,
    this.previewFromLat,
    this.previewFromLng,
    this.previewToLat,
    this.previewToLng,
    this.onMarkerTap,
    this.onMarkerDragEnd,
    this.onCameraIdle,
  });

  final double fromLat;
  final double fromLng;
  final String fromLabel;
  final double? toLat;
  final double? toLng;
  final String? toLabel;
  final String? distanceLabel;
  final double height;
  final double expandedHeight;
  final ValueChanged<GtRouteOption>? onRouteSelected;
  final ValueChanged<List<GtRouteOption>>? onRoutesLoaded;
  /// Called when road routing fails and no usable alternatives are available.
  final VoidCallback? onRoutesLoadFailed;
  /// Notifies host when road route calculation starts or stops.
  final ValueChanged<bool>? onRoutesLoadingChanged;
  /// Monotonic nonce incremented by host to force route recalculation.
  final int routeRequestId;
  final bool enableRouteSelection;
  final int initialRouteIndex;
  final bool canExpand;
  final bool? isExpanded;
  final ValueChanged<bool>? onExpandChanged;
  final VoidCallback? onTap;
  final bool? interactive;
  final bool showAddressFooter;
  final String? bundleId;
  final VoidCallback? onFullscreen;
  final VoidCallback? onBack;

  /// Optional external controller for recenter / zoom. Falls back to internal.
  final GtRouteMapController? controller;

  /// When false, switching routes updates the polyline without refitting camera.
  final bool autoFitOnRouteSelect;

  /// When null, car animation follows legacy rule: interactive || expanded.
  final bool? animateRouteCar;

  /// When false, do not invent a 0 km straight-line route after provider failure.
  final bool includeSyntheticFallback;

  /// When true, A/B markers are tappable and (unless [centerPinAdjust]) draggable.
  final bool enableMarkerAdjust;

  /// Endpoint currently being adjusted; used with preview coords / center pin.
  final GtRouteMapAdjustField? adjustingField;

  /// Hide the adjusting marker so the host can show a fixed center pin.
  final bool centerPinAdjust;

  /// Pending pickup position while adjusting (not committed until host confirms).
  final double? previewFromLat;
  final double? previewFromLng;

  /// Pending drop-off position while adjusting.
  final double? previewToLat;
  final double? previewToLng;

  final ValueChanged<GtRouteMapAdjustField>? onMarkerTap;
  final void Function(GtRouteMapAdjustField field, double lat, double lng)?
      onMarkerDragEnd;
  final void Function(double lat, double lng)? onCameraIdle;

  @override
  State<GtGoogleRouteMap> createState() => _GtGoogleRouteMapState();
}

class _GtGoogleRouteMapState extends State<GtGoogleRouteMap> {
  bool _internalExpanded = false;
  late final GtRouteMapController _internalController;

  GtRouteMapController get _mapController =>
      widget.controller ?? _internalController;

  bool get _hasRoute =>
      widget.toLat != null &&
      widget.toLng != null &&
      widget.toLabel != null &&
      widget.toLabel!.isNotEmpty;

  bool get _isExpanded => widget.isExpanded ?? _internalExpanded;

  @override
  void initState() {
    super.initState();
    _internalController = GtRouteMapController();
  }

  @override
  void didUpdateWidget(covariant GtGoogleRouteMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if ((widget.toLat == null || widget.toLng == null) && _internalExpanded) {
      _internalExpanded = false;
    }
  }

  void _setExpanded(bool expanded) {
    if (_isExpanded == expanded) return;
    setState(() {
      _internalExpanded = expanded;
    });
    widget.onExpandChanged?.call(expanded);
  }

  @override
  Widget build(BuildContext context) {
    final canExpand = widget.canExpand && _hasRoute;
    final isExpanded = canExpand && _isExpanded;
    final currentHeight = isExpanded ? widget.expandedHeight : widget.height;
    final isInteractive = widget.interactive ?? isExpanded;

    final isNativeMobile = !kIsWeb &&
        (Theme.of(context).platform == TargetPlatform.android ||
            Theme.of(context).platform == TargetPlatform.iOS);

    return AnimatedContainer(
      duration:
          isNativeMobile ? Duration.zero : const Duration(milliseconds: 320),
      curve: Curves.easeInOutCubic,
      height: currentHeight,
      width: double.infinity,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(16),
        boxShadow: const [
          BoxShadow(
            color: Color(0x18000000),
            blurRadius: 8,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: Stack(
          fit: StackFit.expand,
          children: [
            // 1. Live Google Map
            map_impl.buildGoogleMapEmbed(
              fromLat: widget.fromLat,
              fromLng: widget.fromLng,
              toLat: _hasRoute ? widget.toLat : null,
              toLng: _hasRoute ? widget.toLng : null,
              onRouteSelected: widget.onRouteSelected,
              onRoutesLoaded: widget.onRoutesLoaded,
              onRoutesLoadFailed: widget.onRoutesLoadFailed,
              onRoutesLoadingChanged: widget.onRoutesLoadingChanged,
              routeRequestId: widget.routeRequestId,
              enableRouteSelection: widget.enableRouteSelection,
              initialRouteIndex: widget.initialRouteIndex,
              interactive: isInteractive,
              isExpanded: isExpanded,
              controller: _mapController,
              autoFitOnRouteSelect: widget.autoFitOnRouteSelect,
              animateRouteCar: widget.animateRouteCar,
              includeSyntheticFallback: widget.includeSyntheticFallback,
              enableMarkerAdjust: widget.enableMarkerAdjust,
              adjustingField: widget.adjustingField,
              centerPinAdjust: widget.centerPinAdjust,
              previewFromLat: widget.previewFromLat,
              previewFromLng: widget.previewFromLng,
              previewToLat: widget.previewToLat,
              previewToLng: widget.previewToLng,
              onMarkerTap: widget.onMarkerTap,
              onMarkerDragEnd: widget.onMarkerDragEnd,
              onCameraIdle: widget.onCameraIdle,
              bundleId: widget.bundleId,
              onTap: () {
                if (canExpand && !isExpanded) {
                  _setExpanded(true);
                }
                widget.onTap?.call();
              },
            ),

            // 2. Responsive Top Overlay (Route badge, Distance badge, and Map Action buttons)
            Positioned(
              left: 10,
              right: 10,
              top: 10,
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final actionButtons = <Widget>[
                    if (isExpanded) ...[
                      _MapIconButton(
                        icon: Icons.center_focus_strong_rounded,
                        tooltip: 'Recenter route',
                        onTap: () => _mapController.recenter(),
                      ),
                    ],
                    if (widget.onFullscreen != null) ...[
                      if (isExpanded) const SizedBox(width: 6),
                      _MapIconButton(
                        icon: Icons.fullscreen_rounded,
                        tooltip: 'Full screen',
                        onTap: widget.onFullscreen!,
                      ),
                    ],
                    if (canExpand) ...[
                      if (isExpanded || widget.onFullscreen != null)
                        const SizedBox(width: 6),
                      _MapIconButton(
                        icon: isExpanded
                            ? Icons.close_fullscreen_rounded
                            : Icons.open_in_full_rounded,
                        tooltip: isExpanded ? 'Collapse map' : 'Expand map',
                        onTap: () => _setExpanded(!isExpanded),
                      ),
                    ],
                  ];

                  final leftWidgets = <Widget>[
                    if (widget.onBack != null) ...[
                      _MapIconButton(
                        icon: Icons.arrow_back_rounded,
                        tooltip: 'Back',
                        onTap: widget.onBack!,
                      ),
                      const SizedBox(width: 6),
                    ],
                    Flexible(
                      child: _Chip(
                        icon: Icons.place,
                        label: _hasRoute ? 'A → B route' : 'A · Pickup',
                      ),
                    ),
                    if (isExpanded) ...[
                      const SizedBox(width: 6),
                      const _Chip(
                        icon: Icons.touch_app_rounded,
                        label: 'Interactive',
                        accentColor: Color(0xFF34C759),
                      ),
                    ],
                  ];

                  final hasDistance = widget.distanceLabel != null &&
                      widget.distanceLabel!.trim().isNotEmpty;
                  final distanceLen =
                      hasDistance ? widget.distanceLabel!.length : 0;
                  final estimatedDistanceWidth =
                      hasDistance ? (distanceLen * 7.5 + 44) : 0;
                  final estimatedLeftWidth = (widget.onBack != null ? 38 : 0) +
                      (_hasRoute ? 105 : 90) +
                      (isExpanded ? 100 : 0);
                  final estimatedRightWidth = actionButtons.length * 38;
                  final fitsOnOneRow = constraints.maxWidth >=
                      (estimatedLeftWidth +
                          estimatedDistanceWidth +
                          estimatedRightWidth +
                          16);

                  if (fitsOnOneRow) {
                    return Row(
                      children: [
                        ...leftWidgets,
                        const Spacer(),
                        if (hasDistance) ...[
                          _Chip(
                            icon: Icons.straighten,
                            label: widget.distanceLabel!,
                            emphasize: true,
                          ),
                          if (actionButtons.isNotEmpty)
                            const SizedBox(width: 6),
                        ],
                        ...actionButtons,
                      ],
                    );
                  }

                  // Responsive 2-tier layout: Route indicator and actions on Row 1, Distance badge on Row 2
                  return Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: leftWidgets,
                            ),
                          ),
                          if (actionButtons.isNotEmpty) ...[
                            const SizedBox(width: 8),
                            Row(
                              mainAxisSize: MainAxisSize.min,
                              children: actionButtons,
                            ),
                          ],
                        ],
                      ),
                      if (hasDistance) ...[
                        const SizedBox(height: 6),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: _Chip(
                            icon: Icons.straighten,
                            label: widget.distanceLabel!,
                            emphasize: true,
                          ),
                        ),
                      ],
                    ],
                  );
                },
              ),
            ),

            // 4. Subtle Floating Hint Pill when Collapsed
            if (canExpand && !isExpanded)
              Positioned(
                left: 16,
                right: 16,
                bottom: 12,
                child: Center(
                  child: IgnorePointer(
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 6,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.72),
                        borderRadius: BorderRadius.circular(20),
                        boxShadow: const [
                          BoxShadow(
                            color: Color(0x33000000),
                            blurRadius: 6,
                            offset: Offset(0, 2),
                          ),
                        ],
                      ),
                      child: const Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            Icons.touch_app_rounded,
                            size: 14,
                            color: Colors.white,
                          ),
                          SizedBox(width: 6),
                          Text(
                            'Tap map to expand & explore',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: Colors.white,
                              letterSpacing: 0.2,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),

            // 5. Full-surface Tap Detector when Collapsed
            if (canExpand && !isExpanded)
              Positioned.fill(
                child: Material(
                  color: Colors.transparent,
                  child: InkWell(
                    onTap: () {
                      _setExpanded(true);
                      widget.onTap?.call();
                    },
                    splashColor: GtColors.brand.withValues(alpha: 0.12),
                    highlightColor: Colors.transparent,
                  ),
                ),
              ),

            // 6. Optional Address Footer (shown when no route or explicitly enabled)
            if (!_hasRoute || widget.showAddressFooter)
              Positioned(
                left: 10,
                right: 10,
                bottom: 10,
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.94),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: GtColors.border),
                  ),
                  child: Text(
                    _hasRoute
                        ? '${_short(widget.fromLabel)}  →  ${_short(widget.toLabel!)}'
                        : widget.fromLabel,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: GtColors.text,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  static String _short(String s) =>
      s.length > 36 ? '${s.substring(0, 36)}…' : s;
}

class _MapIconButton extends StatelessWidget {
  const _MapIconButton({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: Tooltip(
        message: tooltip,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(20),
          child: Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              color: Colors.white,
              shape: BoxShape.circle,
              boxShadow: const [
                BoxShadow(
                  color: Color(0x28000000),
                  blurRadius: 6,
                  offset: Offset(0, 2),
                ),
              ],
              border: Border.all(
                color: const Color(0x18000000),
                width: 0.8,
              ),
            ),
            child: Icon(
              icon,
              size: 16,
              color: GtColors.text,
            ),
          ),
        ),
      ),
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({
    required this.icon,
    required this.label,
    this.emphasize = false,
    this.accentColor,
  });

  final IconData icon;
  final String label;
  final bool emphasize;
  final Color? accentColor;

  @override
  Widget build(BuildContext context) {
    final bgColor = emphasize
        ? GtColors.brand
        : (accentColor != null
            ? accentColor!.withValues(alpha: 0.12)
            : Colors.white);
    final fgColor = emphasize
        ? Colors.white
        : (accentColor ?? GtColors.text);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: bgColor,
        borderRadius: BorderRadius.circular(20),
        border: accentColor != null
            ? Border.all(color: accentColor!.withValues(alpha: 0.4), width: 1)
            : null,
        boxShadow: const [
          BoxShadow(
            color: Color(0x22000000),
            blurRadius: 6,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            icon,
            size: 14,
            color: emphasize ? Colors.white : (accentColor ?? GtColors.brand),
          ),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w800,
                color: fgColor,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
