'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHandler} = require('../server/auth.cjs');

const factor = '00000000-0000-4000-8000-000000000001';
const account = {id:'artist',email_confirmed_at:'2026-11-30',factors:[{id:factor,factor_type:'totp',status:'verified'}]};
async function call(path, replies, {cookie = '__Host-uniify-access=staff-token', method = 'GET', body} = {}) {
  const calls = [];
  const handler = createHandler({
    env: {SUPABASE_PUBLISHABLE_KEY: 'public-test'},
    fetchImpl: async (url, options) => {
      calls.push({url,options});
      const [status, payload] = replies.shift() || [500,{}];
      return {ok:status===200,status,json:async()=>payload};
    }
  });
  const headers = {};
  let status, result;
  await handler({
    url: '/api/auth/' + path, query:{action:path.split('?')[0]}, method, body,
    headers:{cookie,origin:'https://www.uniifyforartists.com','content-type':'application/json'}
  }, {
    setHeader(name,value){headers[name]=value;},
    status(code){status=code;return this;},
    json(value){result=value;}
  });
  return {calls,headers,status,result};
}

test('staff dashboard denies signed-out users and blocks regular artists even with MFA', async () => {
  const anonymous = await call('staff-dashboard', [], {cookie:''});
  assert.equal(anonymous.status,401);
  assert.equal(anonymous.calls.length,0);
  const artist = await call('staff-dashboard', [[200,account],[200,{staff:false,mfa:true}]]);
  assert.equal(artist.status,403);
  assert.equal(artist.calls.length,2);
  assert.equal(artist.headers['Cache-Control'],'no-store');
});

test('staff account cannot read reports before MFA', async () => {
  const response = await call('staff-dashboard', [[200,account],[200,{staff:true,mfa:false}]]);
  assert.equal(response.status,403);
  assert.equal(response.calls.length,2);
  assert.match(response.result.error,/authenticator/i);
});

test('authenticated staff reports use validated filters and the user session', async () => {
  const replies = [[200,account],[200,{staff:true,mfa:true}],[200,{artists:[],totals:null,totalArtists:0}]];
  const response = await call('staff-dashboard?days=90&page=2&q=Test&view=artists',replies);
  assert.equal(response.status,200);
  assert.deepEqual(JSON.parse(response.calls[2].options.body),{
    days:90,page_offset:25,search:'Test',include_overview:false
  });
  assert.equal(response.calls[2].options.headers.Authorization,'Bearer staff-token');
  const invalid = await call('staff-dashboard?page=-1', [[200,account],[200,{staff:true,mfa:true}]]);
  assert.equal(invalid.status,400);
  assert.equal(invalid.calls.length,2);
});

test('staff authenticator verification rotates HttpOnly cookies without returning provider tokens',async()=>{
  const response = await call('staff-verify',[
    [200,account],[200,{staff:true,mfa:false}],[200,{id:'challenge'}],
    [200,{access_token:'verified-access',refresh_token:'verified-refresh'}]
  ],{method:'POST',body:{factor,code:'123456'}});
  assert.equal(response.status,200);
  assert.deepEqual(response.result,{ok:true});
  assert.ok(response.headers['Set-Cookie'].every(value=>value.includes('HttpOnly; Secure; SameSite=Lax')));
});

test('activation and release tabs request the aggregate report and enforce MFA', async () => {
  for (const view of ['activation', 'releases']) {
    const denied = await call('staff-dashboard?view=' + view, [[200,account],[200,{staff:true,mfa:false}]]);
    assert.equal(denied.status,403);
    assert.equal(denied.calls.length,2);
    const allowed = await call('staff-dashboard?view=' + view + '&days=7', [
      [200,account],[200,{staff:true,mfa:true}],[200,{}]
    ]);
    assert.equal(allowed.status,200);
    assert.match(allowed.calls[2].url,/\/rpc\/admin_workspace_report$/);
    assert.deepEqual(JSON.parse(allowed.calls[2].options.body),{report:view,days:7});
  }
});

test('individual artist records require staff MFA and validate the ID before retrieval', async () => {
  const path = 'staff-artist?id=' + factor;
  const denied = await call(path, [[200,account],[200,{staff:true,mfa:false}]]);
  assert.equal(denied.status,403);
  assert.equal(denied.calls.length,2);
  const invalid = await call('staff-artist?id=not-an-id', [[200,account],[200,{staff:true,mfa:true}]]);
  assert.equal(invalid.status,400);
  assert.equal(invalid.calls.length,2);
  const allowed = await call(path, [[200,account],[200,{staff:true,mfa:true}],[200,{name:'Test artist'}]]);
  assert.equal(allowed.status,200);
  assert.match(allowed.calls[2].url,/\/rpc\/admin_artist_record$/);
  assert.deepEqual(JSON.parse(allowed.calls[2].options.body), {artist_id:factor});
});

test('campaign draft writes are authenticated, validated and preserve conflicts', async () => {
  const path = 'staff-save-promotion';
  const body = {id:factor,revision:2,title:'New music',subject:'Release tools',message:'Plan your next release.',
    audience:'Release planners',archived:false};
  const denied = await call(path, [[200,account],[200,{staff:false,mfa:true}]], {method:'POST',body});
  assert.equal(denied.status,403);
  assert.equal(denied.calls.length,2);
  const invalid = await call(path, [[200,account],[200,{staff:true,mfa:true}]],
    {method:'POST',body:{...body,subject:'Hello\nWorld'}});
  assert.equal(invalid.status,400);
  assert.equal(invalid.calls.length,2);
  const conflict = await call(path, [[200,account],[200,{staff:true,mfa:true}],[409,{}]], {method:'POST',body});
  assert.equal(conflict.status,409);
  assert.match(conflict.calls[2].url,/\/rpc\/admin_save_promotion$/);
  const {id,revision,...campaign} = body;
  assert.deepEqual(JSON.parse(conflict.calls[2].options.body),{draft_id:id,expected_revision:revision,campaign});
});

test('campaign archive filtering paginates using the staff session', async () => {
  const allowed = await call('staff-promotions?archived=true&page=2',
    [[200,account],[200,{staff:true,mfa:true}],[200,{total:0,drafts:[]}]]);
  assert.equal(allowed.status,200);
  assert.deepEqual(JSON.parse(allowed.calls[2].options.body),{show_archived:true,page_offset:12});
});

test('landing reviews validate ratings and write under the verified account session', async () => {
  const denied = await call('review', [], {cookie:''});
  assert.equal(denied.status,401);
  const invalid = await call('review', [[200,account]], {method:'POST',body:{rating:6,message:'A useful review.'}});
  assert.equal(invalid.status,400);
  const accepted = await call('review', [[200,account],[200,{rating:4,message:'A useful review.'}]],
    {method:'POST',body:{rating:4,message:' A useful review. ',user_id:factor}});
  assert.equal(accepted.status,200);
  assert.match(accepted.calls[1].url,/\/rpc\/artist_review$/);
  assert.deepEqual(JSON.parse(accepted.calls[1].options.body),{review_rating:4,review_message:'A useful review.'});
  assert.equal(accepted.calls[1].options.headers.Authorization,'Bearer staff-token');
});

test('review inbox and moderation require staff MFA and preserve conflicts', async () => {
  const denied = await call('staff-reviews', [[200,account],[200,{staff:true,mfa:false}]]);
  assert.equal(denied.status,403);
  assert.equal(denied.calls.length,2);
  const list = await call('staff-reviews?filter=reviewed&page=2', [[200,account],[200,{staff:true,mfa:true}],[200,{}]]);
  assert.deepEqual(JSON.parse(list.calls[2].options.body),{review_filter:'reviewed',page_offset:15});
  const timestamp = '2026-11-30T18:43:00.001234+00:00';
  const conflict = await call('staff-update-review', [[200,account],[200,{staff:true,mfa:true}],[409,{}]],
    {method:'POST',body:{id:factor,submittedAt:timestamp,reviewed:true}});
  assert.equal(conflict.status,409);
  assert.deepEqual(JSON.parse(conflict.calls[2].options.body),{artist_id:factor,expected_submission:timestamp,mark_reviewed:true});
});

test('public reviews are available without a session and use the public review projection', async () => {
  const reviews = [{rating:5,message:'The roadmap helped.'}];
  const response = await call('published-reviews', [[200,reviews]], {cookie:''});
  assert.equal(response.status,200);
  assert.deepEqual(response.result,{reviews});
  assert.equal(response.calls.length,1);
  assert.match(response.calls[0].url,/\/rpc\/published_artist_reviews$/);
  assert.equal(response.calls[0].options.headers.Authorization,undefined);
});

test('publishing a review requires staff MFA and sends the submitted version', async () => {
  const body = {id:factor, submittedAt:'2026-11-30T18:43:00.001234+00:00', published:true};
  const denied = await call('staff-publish-review', [[200,account],[200,{staff:true,mfa:false}]], {method:'POST',body});
  assert.equal(denied.status,403);
  const saved = await call('staff-publish-review', [[200,account],[200,{staff:true,mfa:true}],[200,{ok:true}]], {method:'POST',body});
  assert.equal(saved.status,200);
  assert.match(saved.calls[2].url,/\/rpc\/admin_publish_review$/);
  assert.deepEqual(JSON.parse(saved.calls[2].options.body),{artist_id:factor,expected_submission:body.submittedAt,make_public:true});
});

test('a public reviewer name is accepted only with permission to publish', async () => {
  const body = {rating:5,message:'A helpful release workflow.',reviewerName:' Stage Name '};
  const privateResponse = await call('review', [[200,account]], {method:'POST',body:{...body,allowPublication:false}});
  assert.equal(privateResponse.status,400);
  const response = await call('review', [[200,account],[200,{}]],
    {method:'POST',body:{...body,allowPublication:true}});
  assert.equal(response.status,200);
  assert.match(response.calls[1].url,/\/rpc\/save_named_artist_review$/);
  assert.deepEqual(JSON.parse(response.calls[1].options.body),
    {review_rating:5,review_message:body.message,allow_publication:true,reviewer_name:'Stage Name'});
});
