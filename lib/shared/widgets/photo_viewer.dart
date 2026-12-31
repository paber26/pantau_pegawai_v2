import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../core/utils/image_url_utils.dart';
import 'drive_image.dart';

/// Menampilkan foto dokumentasi dalam popup kotak di tengah layar, dengan
/// halaman di belakangnya diburamkan.
///
/// Foto bisa di-zoom dengan dua jari. Popup ditutup lewat tombol ✕, ketuk
/// area buram di luar kotak, geser foto ke bawah (saat tidak di-zoom), atau
/// tombol Esc.
Future<void> showPhotoViewer(BuildContext context, String imageUrl) {
  return showDialog<void>(
    context: context,
    // Peredupan & blur dibuat oleh PhotoViewer agar ikut animasi fade dialog.
    barrierColor: Colors.transparent,
    useSafeArea: false,
    builder: (_) => PhotoViewer(child: _FullDriveImage(imageUrl: imageUrl)),
  );
}

/// Isi popup foto. [child] adalah fotonya; kotak mengikuti ukuran & rasio
/// foto (dibatasi ukuran layar), sehingga ketukan di luar kotak bisa dikenali.
class PhotoViewer extends StatefulWidget {
  const PhotoViewer({super.key, required this.child});

  final Widget child;

  @override
  State<PhotoViewer> createState() => _PhotoViewerState();
}

class _PhotoViewerState extends State<PhotoViewer> {
  final TransformationController _transform = TransformationController();
  bool _zoomed = false;

  @override
  void initState() {
    super.initState();
    _transform.addListener(_onTransformChanged);
  }

  @override
  void dispose() {
    _transform
      ..removeListener(_onTransformChanged)
      ..dispose();
    super.dispose();
  }

  /// Geser ke bawah untuk menutup hanya saat tidak di-zoom; saat di-zoom,
  /// geser dipakai untuk menggeser foto.
  void _onTransformChanged() {
    final zoomed = _transform.value.getMaxScaleOnAxis() > 1.01;
    if (zoomed != _zoomed) setState(() => _zoomed = zoomed);
  }

  void _close() => Navigator.of(context).maybePop();

  @override
  Widget build(BuildContext context) {
    final screen = MediaQuery.sizeOf(context);
    return Material(
      type: MaterialType.transparency,
      child: Stack(
        fit: StackFit.expand,
        children: [
          // Latar: halaman di belakang diburamkan & sedikit diredupkan.
          // Ketukan di luar kotak foto jatuh ke sini dan menutup popup.
          Positioned.fill(
            child: GestureDetector(
              key: const ValueKey('photo-viewer-backdrop'),
              behavior: HitTestBehavior.opaque,
              onTap: _close,
              child: BackdropFilter(
                filter: ui.ImageFilter.blur(sigmaX: 12, sigmaY: 12),
                child: ColoredBox(color: Colors.black.withValues(alpha: 0.35)),
              ),
            ),
          ),
          SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Dismissible(
                  key: const ValueKey('photo-viewer'),
                  direction:
                      _zoomed ? DismissDirection.none : DismissDirection.down,
                  resizeDuration: null,
                  dismissThresholds: const {DismissDirection.down: 0.2},
                  onDismissed: (_) => _close(),
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      minWidth: 160,
                      minHeight: 160,
                      maxWidth: math.min(screen.width * 0.92, 960),
                      maxHeight: screen.height * 0.85,
                    ),
                    child: Material(
                      key: const ValueKey('photo-viewer-box'),
                      color: Colors.grey.shade900,
                      elevation: 12,
                      borderRadius: BorderRadius.circular(16),
                      clipBehavior: Clip.antiAlias,
                      // Kotak menyesuaikan diri dengan halus saat thumbnail
                      // berganti menjadi foto asli.
                      child: AnimatedSize(
                        duration: const Duration(milliseconds: 200),
                        curve: Curves.easeOut,
                        child: Stack(
                          alignment: Alignment.center,
                          children: [
                            InteractiveViewer(
                              transformationController: _transform,
                              child: widget.child,
                            ),
                            Positioned(
                              top: 8,
                              right: 8,
                              child: IconButton(
                                tooltip: 'Tutup',
                                onPressed: _close,
                                style: IconButton.styleFrom(
                                  backgroundColor: Colors.black54,
                                  foregroundColor: Colors.white,
                                ),
                                icon: const Icon(Icons.close),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Foto Drive asli (lewat proxy gambar API), diperkecil agar muat di kotak
/// dengan rasio aslinya. Cache sama dengan `DriveImage`.
///
/// Selama foto asli dimuat, thumbnail dari daftar (biasanya sudah ada di
/// cache) langsung tampil diperbesar dengan indikator loading di atasnya.
class _FullDriveImage extends StatelessWidget {
  const _FullDriveImage({required this.imageUrl});

  final String imageUrl;

  static const Widget _broken =
      Icon(Icons.broken_image_outlined, color: Colors.white54, size: 48);
  static const Widget _loading = CircularProgressIndicator(color: Colors.white);

  @override
  Widget build(BuildContext context) {
    final fileId = ImageUrlUtils.extractFileId(imageUrl);
    if (fileId == null) return _broken;
    final full = DriveImage.source(fileId, thumbnail: false);
    final thumb = DriveImage.source(fileId, thumbnail: true);
    return CachedNetworkImage(
      imageUrl: full.url,
      cacheKey: full.cacheKey,
      fit: BoxFit.contain,
      placeholder: (_, __) => Stack(
        alignment: Alignment.center,
        children: [
          // Thumbnail diperbesar memenuhi kotak sampai foto asli siap.
          SizedBox.expand(
            child: FittedBox(
              child: CachedNetworkImage(
                imageUrl: thumb.url,
                cacheKey: thumb.cacheKey,
                placeholder: (_, __) => const SizedBox.shrink(),
                errorWidget: (_, __, ___) => const SizedBox.shrink(),
              ),
            ),
          ),
          _loading,
        ],
      ),
      errorWidget: (_, __, ___) => _broken,
    );
  }
}
