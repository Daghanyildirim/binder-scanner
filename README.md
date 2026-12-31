# Binder scanner

Point a phone camera at a binder page of Pokémon or One Piece cards and see their prices. Sealed products can be found by their artwork, barcode or name, and graded cards (slabs) can be added by scanning the label. It also keeps a collection with bought and sold prices, and measures how well a card is centered.

Everything runs in the browser, and camera pictures never leave your device. Your collection stays on your device too, unless you log in: then a private copy is saved to the cloud (Firebase) so it is there on your other devices. `web/cloud.js` does this; to run your own copy of the app, put your own Firebase project in it.

- `web/` is the whole app.
- `build/fetch_sealed.py` and then `build/build_sealed.py` make `web/sealed-1.bin` and `web/sealed-2.bin`, which recognise sealed artwork. Run them again to add new products.
- `update_prices.py` refreshes the prices in `web/cards.json` and `web/sealed.json`. A daily job runs it and publishes the site.

Prices are TCGplayer market prices from [tcgcsv.com](https://tcgcsv.com). Image processing uses [OpenCV](https://opencv.org) and label reading uses [Tesseract.js](https://github.com/naptha/tesseract.js) (both Apache 2.0).

Not affiliated with Nintendo, The Pokémon Company, Bandai, TCGplayer or PSA.
