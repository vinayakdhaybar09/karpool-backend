# S3 setup for Karpool photos (development)

For whoever creates the AWS account. Karpool keeps profile and car photos in one **private** S3 bucket. Only the
Karpool server reads or writes it. Nobody uses AWS keys in the app.

Do this in the AWS web console. It takes about 20 minutes.

## 1. The account

1. Turn on **two-step sign-in (MFA)** for the root user: Security credentials → Multi-factor authentication.
2. **Never** use root access keys, and never create keys for the root user.

## 2. The bucket

Open S3 → Create bucket.

| Setting | Value |
|---|---|
| Region | **US West (Oregon) us-west-2** |
| Name | `karpool-photos-dev` (names are global; if taken, add a suffix and tell us the final name) |
| Object Ownership | ACLs disabled (Bucket owner enforced) |
| Block Public Access | **Block all public access: ON** (all four boxes) |
| Versioning | Disabled |
| Default encryption | SSE-S3 (Amazon S3 managed keys) |

Then, on the bucket's **Management** tab, add a lifecycle rule: name `abort-incomplete`, apply to all objects, action
**Delete incomplete multipart uploads after 1 day**.

No CORS rule and no bucket policy are needed.

## 3. The access user (smallest possible permissions)

IAM → Policies → Create policy → JSON. Replace the bucket name if yours differs.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "KarpoolPhotosOnly",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::karpool-photos-dev/*"
    }
  ]
}
```

Name it `karpool-photos-dev-access`. Then IAM → Users → Create user:

- Name `karpool-photos-dev`.
- **No console access.**
- Attach the policy above directly. Nothing else.
- Open the user → Security credentials → Create access key → use case **Application running outside AWS**.
- Copy both values **now**: the secret is shown only once.

## 4. What to send back

| Name | Where it comes from |
|---|---|
| `AWS_REGION` | `us-west-2` |
| `S3_BUCKET` | the bucket's final name |
| `AWS_ACCESS_KEY_ID` | the access key created in step 3 |
| `AWS_SECRET_ACCESS_KEY` | the secret shown once in step 3 |

## 5. Later

Before launch, repeat this with a second bucket (`karpool-photos-production`) and a second user, so test and real photos
never mix.
