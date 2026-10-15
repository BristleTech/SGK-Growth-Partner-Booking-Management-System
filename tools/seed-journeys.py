#!/usr/bin/env python3
"""Phase 12 — seed realistic journeys through the REAL API (development/test only), after tools/dev-reset.sh.
Creates leaders + Reception, then bookings in every reachable state: completed meetings with outcomes, a confirmed
meeting, leader approval / rejection, Admin rejection, partner and SGK cancellations, a suggested slot, a confirmed
reschedule, a block and a holiday. Requires the API, worker and web running and OTP test mode."""
import os
import json, os, subprocess, time, urllib.request, http.cookiejar, datetime, sys
BASE='http://localhost:3000/api/v1'
API_DIR='/home/claude/SGK-Growth-Partner-Booking-Management-System/apps/api'
class S:
    def __init__(s):
        s.cj=http.cookiejar.CookieJar(); s.op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(s.cj))
    def csrf(s):
        return next((c.value for c in s.cj if c.name=='sgk_csrf'),'')
    def req(s,method,path,body=None):
        data=json.dumps(body).encode() if body is not None else None
        r=urllib.request.Request(BASE+path,data=data,method=method,headers={'Content-Type':'application/json','X-CSRF-Token':s.csrf()})
        try:
            with s.op.open(r) as resp: t=resp.read(); return resp.status,(json.loads(t) if t else None)
        except urllib.error.HTTPError as e: t=e.read(); return e.code,(json.loads(t) if t else None)
def otp_code(m):
    lines=open('/tmp/otp-outbox.txt').read().strip().split('\n')
    return [l.split()[1] for l in lines if l.startswith('+91'+m+' ')][-1]
def partner(m):
    s=S(); st,b=s.req('POST','/auth/gp/request-otp',{'mobile':m}); time.sleep(0.3)
    st,b=s.req('POST','/auth/gp/verify-otp',{'challengeId':b['challengeId'],'code':otp_code(m)}); assert st==200,(st,b); return s
def totp(secret):
    return subprocess.check_output(['node','-e',f"console.log(require('otplib').authenticator.generate('{secret}'))"],cwd=API_DIR).decode().strip()
def staff(email,pw,secret_file):
    s=S(); st,b=s.req('POST','/auth/staff/login',{'email':email,'password':pw}); assert st==200,(email,st,b)
    if b.get('enrolmentRequired'):
        st,b2=s.req('POST','/auth/staff/second-factor/setup'); open(secret_file,'w').write(b2['secret'])
    sec=open(secret_file).read().strip()
    st,b=s.req('POST','/auth/staff/second-factor',{'code':totp(sec)}); assert st==200,(email,st,b); return s
def day(n):
    d=datetime.date.today()+datetime.timedelta(days=n)
    while d.weekday()==6: d+=datetime.timedelta(days=1)
    return d.isoformat()
def book(p,date,cabin,slot,dm,guest):
    st,h=p.req('POST','/booking-holds',{'date':date,'cabinCode':cabin,'slotCode':slot})
    if st==409 and h['error']['code']=='SLOT_NOT_AVAILABLE':
        av=p.req('GET',f'/availability?date={date}')[1]
        cab,sl=[(c['code'],x['code']) for c in av['cabins'] for x in c['slots'] if x['state']=='AVAILABLE'][0]
        st,h=p.req('POST','/booking-holds',{'date':date,'cabinCode':cab,'slotCode':sl})
    assert st==201,(st,h)
    st,b=p.req('POST','/bookings',{'holdId':h['holdId'],'guests':[{'name':'Ravi Guest','mobile':guest}],'purposeCode':'INVESTMENT_MEET',
        'agenda':'Discuss a joint venture on a commercial plot and the investment timeline for 2027.','requestedDecisionMaker':dm,'specialRequirements':['WATER']})
    assert st==201,(st,b); return b['referenceId']
def bid(admin,ref):
    st,l=admin.req('GET','/admin/bookings?tab=review&q='+ref); return l['items'][0]['id']


PW='Dev-leader-pass-123'
def idref(admin,ref):
    st,l=admin.req('GET','/admin/bookings?tab=all&q='+ref); return l['items'][0]['id']
def confirmed(admin,L,p,date,cabin,slot,dm,guest):
    ref=book(p,date,cabin,slot,dm,guest); i=idref(admin,ref)
    if dm!='NONE':
        admin.req('POST',f'/admin/bookings/{i}/route',{}); L[dm].req('POST',f'/leadership/requests/{i}/approve',{})
    st,c=admin.req('POST',f'/admin/bookings/{i}/confirm',{'verified':True}); assert c['status']=='CONFIRMED',c
    return ref,i
def cell(admin,date,cabin,slotidx):
    st,cal=admin.req('GET',f'/admin/calendar?date={date}'); return [c for c in cal['rows'][slotidx]['cells'] if c['cabinCode']==cabin][0]['state']


import secrets, requests, random
DB=os.environ['DATABASE_URL']
def sql(q):
    return subprocess.check_output(['psql',DB,'-At','-F','|','-c',q]).decode().strip()
def ntf(where):
    return sql(f"select event_type||':'||recipient_type||':'||channel||':'||status||coalesce(':'||skip_reason,'') from platform.notifications where {where} order by created_at, recipient_type, channel")
def counts(where):
    rows=ntf(where).split('\n') if ntf(where) else []
    from collections import Counter
    return dict(Counter(':'.join(r.split(':')[1:]) for r in rows))


import secrets
admin=staff('admin@sgk.local',os.environ['FIRST_ADMIN_PASSWORD'],'/tmp/sec-admin')
for r in ['MD','CEO','BDM']: admin.req('POST','/admin/staff',{'fullName':f'Dev {r}','email':f'{r.lower()}@sgk.local','role':r,'password':PW})
recpw='Rec-'+secrets.token_urlsafe(14)
admin.req('POST','/admin/staff',{'fullName':'Ravi Reception','email':'reception@sgk.local','role':'RECEPTION','password':recpw})
REC=S(); REC.req('POST','/auth/staff/login',{'email':'reception@sgk.local','password':recpw})
L={r:staff(f'{r.lower()}@sgk.local',PW,f'/tmp/sec-{r}') for r in ['MD','CEO','BDM']}
P={k:partner(m) for k,m in zip('ABCDE',['9811122233','9822233344','9833344455','9844455566','9855566677'])}
T=datetime.date.today().isoformat(); D1,D2,D3,D4,D5=day(1),day(2),day(3),day(4),day(5)
g=iter(range(9876502001,9876502100))
def bk(p,date,cab,slot,dm): ref=book(P[p],date,cab,slot,dm,str(next(g))); return ref, idref(admin,ref)
conf=lambda i: admin.req('POST',f'/admin/bookings/{i}/confirm',{'verified':True})
ok={'photoIdVerified':True,'cabinReady':True,'method':'MANUAL_SEARCH','guestsPresent':1}
# today (meeting day): A, B completed; C stays confirmed
# Today's meetings (check-in and completion need the meeting day). Slots 5 pm (SGK-06) and 6 pm (SGK-07) must still be
# bookable; later in the day this part is skipped (correct behaviour: a started slot cannot be booked).
ist_now=datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=5,minutes=30)))
rA=rB=rC=None
if datetime.date.today().weekday()!=6 and ist_now.hour<17:
    rA,iA=bk('A',T,'CAB-LOTUS','SGK-06','NONE'); rB,iB=bk('B',T,'CAB-NANDI','SGK-06','NONE'); rC,iC=bk('C',T,'CAB-VAJRA','SGK-07','NONE')
    for i in (iA,iB,iC): conf(i)
    REC.req('POST',f'/reception/bookings/{iA}/check-in',ok); REC.req('POST',f'/reception/bookings/{iB}/check-in',ok)
    REC.req('POST',f'/reception/bookings/{iA}/complete',{'outcomeCode':'POSITIVE_NEXT_STEP','followUpRequired':True,'followUpDate':D3,'followUpOwnerCode':'RELATIONSHIP_MANAGER'})
    REC.req('POST',f'/reception/bookings/{iB}/complete',{'outcomeCode':'OTHER','notes':'Smoke private note'})
else:
    print('Skipping today\'s check-in/completion journeys: today\'s 5 pm and 6 pm slots are no longer bookable.')
# day 1
r1,i1=bk('A',D1,'CAB-AAKASH','SGK-02','CEO'); admin.req('POST',f'/admin/bookings/{i1}/route',{}); L['CEO'].req('POST',f'/leadership/requests/{i1}/approve',{}); conf(i1)
r2,i2=bk('B',D1,'CAB-LOTUS','SGK-03','MD'); admin.req('POST',f'/admin/bookings/{i2}/route',{}); L['MD'].req('POST',f'/leadership/requests/{i2}/reject',{'reasonCode':'SCHEDULE_CONFLICT'})
r3,i3=bk('C',D1,'CAB-SURYA','SGK-01','NONE'); admin.req('POST',f'/admin/bookings/{i3}/reject',{'reasonCode':'NOT_RELEVANT_NOW'})
r4,i4=bk('D',D1,'CAB-LOTUS','SGK-01','NONE'); P['D'].req('POST',f'/bookings/{r4}/cancel')
r5,i5=bk('E',D1,'CAB-NANDI','SGK-01','NONE'); conf(i5); admin.req('POST',f'/admin/bookings/{i5}/cancel',{'reasonCode':'OFFICE_CLOSURE'})
# day 2
r6,i6=bk('A',D2,'CAB-VAJRA','SGK-04','BDM'); admin.req('POST',f'/admin/bookings/{i6}/route',{})
opt=L['BDM'].req('GET',f'/leadership/requests/{i6}/suggestion-options?date={D2}')[1]['options'][0]
L['BDM'].req('POST',f'/leadership/requests/{i6}/suggest-slot',{'date':D2,'cabinCode':opt['cabinCode'],'slotCode':opt['slotCode']})
r7,i7=bk('B',D2,'CAB-AAKASH','SGK-05','NONE'); conf(i7)
st,h=P['B'].req('POST','/booking-holds',{'date':D3,'cabinCode':'CAB-AAKASH','slotCode':'SGK-05'}); st,ch=P['B'].req('POST',f'/bookings/{r7}/reschedule',{'holdId':h['holdId']})
ic=idref(admin,ch['referenceId']); conf(ic)
admin.req('POST','/admin/cabin-blocks',{'date':D4,'cabinCode':'CAB-SURYA','slotCode':'SGK-07','reasonCode':'MAINTENANCE'})
admin.req('POST','/admin/holidays',{'date':D5,'name':'Smoke holiday'})

print('Seeded:', json.dumps({'today': T, 'refs': [x for x in [rA, rB, rC, r1, r2, r3, r4, r5, r6, r7, ch['referenceId']] if x]}))
