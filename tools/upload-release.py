#!/usr/bin/env python3
"""Replace the catalog GitHub Release assets with the local dist artifacts.

The token is read from GITHUB_TOKEN/GH_TOKEN, or prompted for without echo.
It is never printed or written to disk.
"""

import getpass
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

REPO = 'zhangwk/idrive7-mgu-sideview-dual'
TAG = 'catalog'
API = 'https://api.github.com'
UPLOADS = 'https://uploads.github.com'


def content_type_for(name):
    if name.endswith('.tgz') or name.endswith('.tar.gz'):
        return 'application/gzip'
    if name.endswith('.png'):
        return 'image/png'
    if name.endswith('.json'):
        return 'application/json'
    return 'application/octet-stream'


def unique_names(names):
    seen = set()
    result = []
    for name in names:
        if name not in seen:
            seen.add(name)
            result.append(name)
    return result


def api(path, method='GET', payload=None, host=API, content_type=None):
    url = host + path
    data = None
    headers = {
        'Accept': 'application/vnd.github+json',
        'Authorization': 'Bearer ' + TOKEN,
        'User-Agent': 'sideview-dual-release-uploader'
    }
    if payload is not None:
        data = payload
        headers['Content-Type'] = content_type or 'application/json'
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
            return json.loads(body) if body else None
    except urllib.error.HTTPError as err:
        detail = err.read().decode('utf-8', 'replace')
        raise RuntimeError('%s %s failed: HTTP %d %s' %
                           (method, path, err.code, detail))


def main():
    global TOKEN
    TOKEN = os.environ.get('GITHUB_TOKEN') or os.environ.get('GH_TOKEN')
    if not TOKEN:
        TOKEN = getpass.getpass('GitHub token: ')
    if not TOKEN:
        raise RuntimeError('empty GitHub token')

    dist = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'dist'))
    with open(os.path.join(dist, 'catalog.json'), 'r', encoding='utf-8') as handle:
        catalog = json.load(handle)
    components = catalog.get('components') or []
    if not components:
        raise RuntimeError('catalog.json has no components')
    version = components[0]['version']
    upload_names = [component['artifact']['name'] for component in components]
    upload_names.extend(component['icon'] for component in components if component.get('icon'))
    upload_names.append('catalog.json')
    upload_names = unique_names(upload_names)

    uploads = []
    for name in upload_names:
        path = os.path.join(dist, name)
        if not os.path.isfile(path):
            raise RuntimeError('missing release asset: ' + path)
        uploads.append((name, path, content_type_for(name)))

    release = api('/repos/%s/releases/tags/%s' % (REPO, TAG))
    release_id = release['id']

    for asset in release.get('assets', []):
        name = asset['name']
        if name in upload_names or name.endswith('.tgz') or name.endswith('.png'):
            print('delete', name)
            api('/repos/%s/releases/assets/%d' % (REPO, asset['id']), method='DELETE')

    for name, path, content_type in uploads:
        with open(path, 'rb') as handle:
            payload = handle.read()
        query = urllib.parse.urlencode({'name': name})
        print('upload', name)
        api('/repos/%s/releases/%d/assets?%s' % (REPO, release_id, query),
            method='POST', payload=payload, host=UPLOADS, content_type=content_type)

    check = api('/repos/%s/releases/tags/%s' % (REPO, TAG))
    print('version', version)
    print('tag', check['tag_name'])
    print('draft', check['draft'], 'prerelease', check['prerelease'])
    for asset in check.get('assets', []):
        print('asset', asset['name'], asset['size'])


if __name__ == '__main__':
    try:
        main()
    except Exception as err:
        print('ERROR: ' + str(err), file=sys.stderr)
        sys.exit(1)
