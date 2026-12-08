# Rebuilds index.html from src/app.html + the js modules in src/.
import os
d=os.path.dirname(os.path.abspath(__file__))
s=open(d+'/src/app.html').read()
for ph,f in [('/*CORE*/','core.js'),('/*GEO*/','geo.js'),('/*CAL*/','calgary.js'),('/*OPT*/','optimize.js'),('/*CLOUD*/','cloud.js')]:
    s=s.replace(ph,open(d+'/src/'+f).read().replace('</script','<\\/script'))
import time
s=s.replace('__BUILD_ID__',time.strftime('%Y%m%d%H%M%S',time.gmtime()))
open(d+'/index.html','w').write(s); print('built index.html')
