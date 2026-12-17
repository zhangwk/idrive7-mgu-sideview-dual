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
    version = catalog['components'][0]['version']
    names = [component['artifact']['name'] for component in catalog['components']]
    names.append('catalog.json')

    release = api('/repos/%s/releases/tags/%s' % (REPO, TAG))
    release_id = release['id']

    for asset in release.get('assets', []):
        name = asset['name']
        if name in names or name.endswith('.tgz'):
            print('delete', name)
            api('/repos/%s/releases/assets/%d' % (REPO, asset['id']), method='DELETE')

    for name in names:
        path = os.path.join(dist, name)
        with open(path, 'rb') as handle:
            payload = handle.read()
        content_type = 'application/json' if name == 'catalog.json' else 'application/gzip'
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
