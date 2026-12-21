FROM --platform=linux/amd64 python:3.13-slim

WORKDIR /opt/scruhuge
ENV PYTHONUNBUFFERED=1
ENV TZ=Asia/Shanghai
ENV SCRUHUGE_HOST_ROOT=/host

RUN if [ -f /etc/apt/sources.list.d/debian.sources ]; then sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list.d/debian.sources; else sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list; fi     && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends     smartmontools util-linux ca-certificates tzdata     && rm -rf /var/lib/apt/lists/*     && ln -snf /usr/share/zoneinfo/$TZ /etc/localtime     && echo $TZ > /etc/timezone

COPY mock_server.py collector_client.py /opt/scruhuge/
COPY collector /opt/scruhuge/collector
COPY frontend /opt/scruhuge/frontend
RUN mkdir -p /opt/scruhuge/config

EXPOSE 3000
VOLUME ["/opt/scruhuge/config"]

CMD ["python", "/opt/scruhuge/mock_server.py"]
