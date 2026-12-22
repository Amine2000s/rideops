# ---------- Stage 1: build ----------
# Installs the Python packages into a virtual environment (a self-contained folder)
FROM python:3.12.8-slim AS build
WORKDIR /app
RUN python -m venv /venv
ENV PATH="/venv/bin:$PATH"
# Only the dependency list first, so code edits don't redo pip install (build cache)
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# ---------- Stage 2: runtime (this becomes the image) ----------
FROM python:3.12.8-slim AS runtime
# Print logs immediately instead of keeping them in a buffer
ENV PYTHONUNBUFFERED=1
# Use the venv's python and packages
ENV PATH="/venv/bin:$PATH"
# A normal user, so the program doesn't run as root
RUN useradd --uid 1000 --no-create-home app
WORKDIR /app
# Take only the installed packages from stage 1
COPY --from=build /venv /venv
COPY app.py ./
USER app
# Documents the port (it doesn't publish it: that's -p at docker run)
EXPOSE 8000
# Exec form: python is PID 1; uvicorn handles SIGTERM itself
CMD ["python", "app.py"]
