import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pantau_pegawai/shared/widgets/photo_viewer.dart';

/// Membuka [PhotoViewer] berisi "foto" 200x100 di tengah layar 400x800.
Future<void> _open(WidgetTester tester) async {
  tester.view.physicalSize = const Size(400, 800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(MaterialApp(
    home: Builder(
      builder: (context) => ElevatedButton(
        onPressed: () => showDialog<void>(
          context: context,
          useSafeArea: false,
          builder: (_) => const PhotoViewer(
            child: SizedBox(
              key: ValueKey('foto'),
              width: 200,
              height: 100,
              child: ColoredBox(color: Colors.white),
            ),
          ),
        ),
        child: const Text('buka'),
      ),
    ),
  ));
  await tester.tap(find.text('buka'));
  await tester.pumpAndSettle();
  expect(find.byType(PhotoViewer), findsOneWidget);
}

void main() {
  testWidgets('popup kotak di tengah dengan latar buram, bukan hitam penuh',
      (tester) async {
    await _open(tester);
    // Overlay tetap selayar (untuk blur & ketukan di luar kotak).
    expect(tester.getSize(find.byType(PhotoViewer)), const Size(400, 800));
    expect(find.byType(BackdropFilter), findsOneWidget);

    // Foto di tengah, di dalam kotak yang lebih kecil dari layar.
    expect(tester.getCenter(find.byKey(const ValueKey('foto'))),
        const Offset(200, 400));
    final box = tester.getSize(find.byKey(const ValueKey('photo-viewer-box')));
    expect(box.width, lessThan(400));
    expect(box.height, lessThan(800));
    final material = tester
        .widget<Material>(find.byKey(const ValueKey('photo-viewer-box')));
    expect(material.borderRadius, BorderRadius.circular(16));
  });

  testWidgets('showPhotoViewer tidak memakai barrier hitam', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => ElevatedButton(
          onPressed: () => showPhotoViewer(context, 'bukan-url-drive'),
          child: const Text('buka'),
        ),
      ),
    ));
    await tester.tap(find.text('buka'));
    await tester.pumpAndSettle();
    final barrier = tester.widgetList<ModalBarrier>(find.byType(ModalBarrier)).last;
    expect(barrier.color, anyOf(isNull, Colors.transparent));
  });

  testWidgets('tombol Tutup menutup', (tester) async {
    await _open(tester);
    await tester.tap(find.byTooltip('Tutup'));
    await tester.pumpAndSettle();
    expect(find.byType(PhotoViewer), findsNothing);
  });

  testWidgets('ketuk foto tidak menutup, ketuk area buram di luar kotak menutup',
      (tester) async {
    await _open(tester);

    await tester.tapAt(const Offset(200, 400)); // tengah foto
    await tester.pumpAndSettle();
    expect(find.byType(PhotoViewer), findsOneWidget);

    await tester.tapAt(const Offset(200, 650)); // di bawah foto
    await tester.pumpAndSettle();
    expect(find.byType(PhotoViewer), findsNothing);
  });

  testWidgets('geser foto ke bawah menutup', (tester) async {
    await _open(tester);
    await tester.drag(find.byKey(const ValueKey('foto')), const Offset(0, 400));
    await tester.pumpAndSettle();
    expect(find.byType(PhotoViewer), findsNothing);
  });
}
