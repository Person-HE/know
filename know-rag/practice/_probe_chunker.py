from know_rag.ingest.chunker import sliding_window_chunk, _clamp_overlap

unit = "系" * 36 + "。"
text = unit * 200
print("len(text) =", len(text))
for mx, ov in [(1000, 200), (300, 299), (50, 49), (120, 60)]:
    ch = sliding_window_chunk(text, mx, ov)
    starts = [c.start_offset for c in ch]
    mono = all(b > a for a, b in zip(starts, starts[1:]))
    print(f"max={mx} overlap={ov} clamped={_clamp_overlap(mx, ov, 0.5)} "
          f"n_chunks={len(ch)} mono={mono} first={starts[:4]} last={starts[-3:]} "
          f"end_last={ch[-1].end_offset}")
