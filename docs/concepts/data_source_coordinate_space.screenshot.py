rec.begin(
    {
        "layers": [
            {
                "type": "image",
                "source": "precomputed://gs://neuroglancer-public-data/flyem_fib-25/image",
                "tab": "source",
                "name": "image",
            }
        ],
        "selectedLayer": {"layer": "image", "visible": True},
    }
)

page = rec.webdriver.page

rec.add_label(
    elements=(
        page.locator(".neuroglancer-coordinate-space-transform-source-label").all()
        + page.locator(
            ".neuroglancer-coordinate-space-transform-input-scale-container",
        ).all()
    ),
    caption="Data source coordinate space",
)

rec.add_label(
    elements=(
        page.locator(".neuroglancer-coordinate-space-transform-coeff").all()
        + page.locator(".neuroglancer-coordinate-space-transform-output-label").all()
    ),
    caption="Coordinate transform",
)
