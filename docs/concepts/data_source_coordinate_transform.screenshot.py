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
rec.add_labels(
    [
        (
            page.locator(
                ".neuroglancer-coordinate-space-transform-input-scale-container",
            ).all(),
            "top",
            "Source dimension units",
        ),
        (
            page.locator(".neuroglancer-coordinate-space-transform-coeff").all(),
            "bottom",
            "Affine transform matrix",
        ),
        (
            page.locator(".neuroglancer-coordinate-space-transform-output-label").all(),
            "left",
            "Output dimension labels",
        ),
        (
            page.locator(
                ".neuroglancer-coordinate-space-transform-output-scale-container",
            ).all(),
            "bottom",
            "Output dimension units",
        ),
        (
            page.locator(
                ".neuroglancer-coordinate-space-transform-output-extend"
            ).all(),
            "left",
            "Extend output space",
        ),
    ]
)
