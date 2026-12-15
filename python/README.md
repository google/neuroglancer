# Neuroglancer Python Integration

This package provides a Python interface for controlling
[Neuroglancer](https://github.com/google/neuroglancer), a web-based 3-d
volumetric data viewer.

The following features are supported:
 - Viewing in-memory NumPy arrays (or any other array type with a similar
   interface, including HDF5 arrays loaded through h5py)
 - Reading and writing the Neuroglancer viewer state from Python
 - Changing Neuroglancer key and mouse bindings
 - Defining actions (to be triggered by key or mouse bindings) that cause a
   Python callback to be invoked.

It starts a local web server for communicating state changes using sockjs,
serving a copy of the Neuroglancer client code, and for serving data to the
Neuroglancer client if Python data sources are used.

## Installation

It is recommended that you activate a suitable Python virtual environment before installing.

You can install the latest published package from [PyPI](https://pypi.org/project/neuroglancer)
with:

```shell
pip install neuroglancer
```

In most cases, this will use a prebuilt binary wheel, which requires neither node.js (to build the
Neuroglancer client) nor a C++ compiler.  If no binary wheel is available for your platform, a
source distribution (sdist) will be used instead, which requires a C++ compiler to build but does
not require node.js (the source distribution includes a prebuilt copy of the Neuroglancer client).

### Direct installation from remote git repository

To install the latest version from the Neuroglancer git repository, you can use:

```shell
pip install git+https://github.com/google/neuroglancer
```

Note that installing from a git repository requires Node.js and a C++ compiler.

To install a specific commit `XXXXXXXXX`:

```shell
pip install git+https://github.com/google/neuroglancer@XXXXXXXXX
```

In another Python package, you can declare a dependency on a git version using the syntax:

```python
setup(
    name='<package>',
    ...,
    install_requires=[
        ...,
        'neuroglancer @ git+https://github.com/google/neuroglancer@XXXXXXXXX',
    ],
)
```

### Installation from local checkout of git repository

You can also install from a local checkout of the git repository.  Two forms of installation are
supported: normal installation, and an editable installation for development purposes.

As with installation from a remote git repository, installation from a local checkout requires
Node.js to build the Neuroglancer client and a C++ compiler to build the C++ mesh generation
extension module.

#### Normal installation

For normal installation, run the following from the root of the repository:

```shell
pip install .
```

That will automatically build the Neuroglancer client using Node.js if it has
not already been built (i.e. if `neuroglancer/static/client/index.html` does not
exist).  To rebuild the Neuroglancer client explicitly, you can use:

```shell
npm run build-python
```

#### Editable installation (for development purposes)

For development of Neuroglancer itself, you can use [uv](https://astral.sh/uv)
to automatically set up an *editable* installation.

```shell
uv sync
```

Any changes you make to the .py source files take effect the next time the package is imported,
without the need to reinstall.  If you make changes to the Neuroglancer client, you still need to
rebuild it with `npm run build-python`.  You can also keep the Neuroglancer client continuously
up-to-date by running `npm run build-python:watch`.

## Examples

See the example programs in the [examples/](examples/) directory.  Run them
using the Python interpreter in interactive mode, e.g.

```shell
uv run python -i example.py
```

or using the IPython magic command

```
%run -i python.py
```

Do not run an example non-interactively as

```shell
uv run python example.py
```
because then the server will exit immediately.

## Mesh generation

For in-memory segmentation volumes, mesh representations of the surface of each
object can be generated on-demand as they are requested by the client (e.g. due
to the user selecting a segment)

## Security

By default the server binds only to the `127.0.0.1` address, and for protection
against cross-site scripting attacks only accepts requests that include a valid
randomly-generated 160-bit secret key.

## Test suite

The test suite can be run using the `nox` command. Browser tests use Playwright
with Chromium (`--browser chrome`) or Firefox (`--browser firefox`) and require
WebGL2. Install the browsers for the Playwright version pinned in the lockfile:

```shell
uv sync --locked --no-install-workspace --no-default-groups --extra webdriver
uv run --no-sync playwright install chromium firefox
```

On Linux, use `playwright install --with-deps firefox` to also install system
dependencies, including Xvfb. Firefox's headless mode does not provide WebGL,
so run it under Xvfb when a display is unavailable.

```shell
# Run Firefox under Xvfb (Linux only)
uvx nox -s test_xvfb -- --browser firefox

# Run Chromium with a visible browser window
uvx nox -s test -- --browser chrome

# Run Firefox with a visible browser window
uvx nox -s test -- --browser firefox

# To run only tests that do not require a browser
uvx nox -s test -- --skip-browser-tests
```

Python scripts that use `neuroglancer.webdriver` still install the `webdriver`
extra. Use `webdriver.page` for Playwright operations such as `page.evaluate`
and `page.locator`, and use the webdriver as a context manager to close the browser.
