---
layout: page
title: Blog
permalink: /blog/
nav_order: 3
---

{% for post in site.posts %}
- [{{ post.title }}]({{ post.url | prepend: site.baseurl }}) — {{ post.date | date: "%Y-%m-%d" }}
{% endfor %}

{% if site.posts.size == 0 %}
_No posts yet. Check back soon._
{% endif %}
