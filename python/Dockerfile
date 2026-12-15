FROM python:3.13-bookworm

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /neuroglancer
COPY . .
RUN pip install '.[webdriver]' && python -m playwright install --with-deps chromium
